import { X } from 'lucide-react';

interface ProofModalProps {
  proofUrl: string | null;
  title?: string;
  onClose: () => void;
}

export function ProofModal({ proofUrl, title, onClose }: ProofModalProps) {
  if (!proofUrl) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="rh-surface-elevated relative w-full max-w-2xl p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between border-b-2 border-[#111111]/15 pb-3">
          <h3 className="text-base font-black text-[#111111]">{title || 'معاينة إثبات التحويل'}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rh-btn-gold rounded-lg p-1.5"
            aria-label="إغلاق"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex max-h-[75vh] items-center justify-center overflow-auto rounded-xl border-2 border-[#111111] bg-[#f8fafc] p-2">
          <img
            src={proofUrl}
            alt="إثبات التحويل"
            className="max-h-[70vh] w-auto rounded object-contain"
          />
        </div>
      </div>
    </div>
  );
}
