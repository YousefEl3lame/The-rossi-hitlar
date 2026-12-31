export interface LicensedEpisode {
  buffer: Buffer;
  fileName: string;
  title: string;
  license: string;
}

const ALLOWED_LICENSES = [
  /creativecommons\.org\/publicdomain\/zero\/1\.0/i,
  /creativecommons\.org\/publicdomain\/mark\/1\.0/i,
  /creativecommons\.org\/licenses\/by\/4\.0/i,
  /creativecommons\.org\/licenses\/by-sa\/4\.0/i,
];

function isRedistributableLicense(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_LICENSES.some((pattern) => pattern.test(value));
}

function escapeArchiveQuery(value: string): string {
  return value.replace(/[\\+\-!(){}\[\]^"~*?:\\/]/g, " ").replace(/\s+/g, " ").trim();
}

export async function findLicensedEpisode(seriesName: string, episodeNumber: number): Promise<LicensedEpisode | null> {
  const cleanName = seriesName.trim().slice(0, 100);
  if (cleanName.length < 2 || !Number.isInteger(episodeNumber) || episodeNumber < 1 || episodeNumber > 9999) {
    throw new Error("اسم المسلسل ورقم الحلقة غير صالحين.");
  }

  const searchUrl = new URL("https://archive.org/advancedsearch.php");
  searchUrl.searchParams.set("q", `title:"${escapeArchiveQuery(cleanName)}" AND mediatype:movies`);
  searchUrl.searchParams.append("fl[]", "identifier");
  searchUrl.searchParams.append("fl[]", "title");
  searchUrl.searchParams.set("rows", "20");
  searchUrl.searchParams.set("output", "json");

  const searchResponse = await fetch(searchUrl, { signal: AbortSignal.timeout(12000) });
  if (!searchResponse.ok) throw new Error("مصدر الأرشيف غير متاح حاليًا.");
  const searchData = await searchResponse.json() as { response?: { docs?: Array<{ identifier?: string; title?: string }> } };
  const candidates = searchData.response?.docs ?? [];
  const episodePattern = new RegExp(`(?:episode|ep|e|الحلقة|ح)\\s*0*${episodeNumber}\\b`, "i");

  for (const candidate of candidates) {
    const identifier = candidate.identifier;
    if (!identifier) continue;
    const metadataResponse = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!metadataResponse.ok) continue;
    const metadata = await metadataResponse.json() as {
      metadata?: { title?: string; licenseurl?: string; license?: string };
      files?: Array<{ name?: string; size?: string | number; source?: string }>;
    };
    const license = metadata.metadata?.licenseurl || metadata.metadata?.license || "";
    if (!isRedistributableLicense(license)) continue;

    const title = String(metadata.metadata?.title || candidate.title || identifier);
    const searchableNames = [title, ...(metadata.files ?? []).map((file) => file.name || "")].join(" ");
    if (!episodePattern.test(searchableNames)) continue;

    const file = (metadata.files ?? [])
      .filter((item) => item.name && /\.(mp4|m4v|webm)$/i.test(item.name))
      .filter((item) => !item.name!.includes("__ia_thumb"))
      .filter((item) => item.source === "original" || !item.source)
      .filter((item) => !item.size || Number(item.size) <= 100000 * 1024 * 1024)
      .sort((left, right) => Number(right.size || 0) - Number(left.size || 0))[0];
    if (!file?.name) continue;

    const encodedPath = file.name.split("/").map(encodeURIComponent).join("/");
    const mediaResponse = await fetch(`https://archive.org/download/${encodeURIComponent(identifier)}/${encodedPath}`, {
      signal: AbortSignal.timeout(45000),
    });
    if (!mediaResponse.ok || Number(mediaResponse.headers.get("content-length") || 0) > 100000 * 1024 * 1024) continue;
    const buffer = Buffer.from(await mediaResponse.arrayBuffer());
    if (!buffer.length || buffer.length > 100000 * 1024 * 1024) continue;

    return { buffer, fileName: file.name.split("/").pop() || `episode-${episodeNumber}.mp4`, title, license };
  }
  return null;
}
