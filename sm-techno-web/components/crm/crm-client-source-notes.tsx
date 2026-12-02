export function ClientSourceNotes({ note, className }: { note: string; className?: string }) {
  if (!note.trim()) return null;

  return (
    <div className={className}>
      <h3 className="font-semibold">Сведения о клиенте</h3>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</p>
    </div>
  );
}
