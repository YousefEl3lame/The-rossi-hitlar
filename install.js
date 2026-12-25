const { execSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const mode = process.argv[2] || "baileys"; // baileys | wweb

function run(cmd) {
  console.log(`> ${cmd}`);
  execSync(cmd, { stdio: "inherit" });
}

console.log("=== بدء تنصيب بوت واتساب ===");

if (!fs.existsSync(path.join(__dirname, "node_modules"))) {
  run("npm install");
} else {
  console.log("الحزم مثبتة مسبقًا.");
}

if (mode === "wweb") {
  console.log("تشغيل وضع WhatsApp Web.js...");
  const child = spawn("node", ["wweb-bot.js"], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code));
} else {
  console.log("تشغيل وضع Baileys...");
  const child = spawn("node", ["baileys-bot.js"], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code));
}
