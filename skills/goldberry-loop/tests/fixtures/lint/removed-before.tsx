export function Row({ onClose, item }) {
  return (
    <div>
      <button aria-label="Close" onClick={onClose}>×</button>
      <img src="/a.png" alt="Logo" width="16" height="16" />
      <input id="q" placeholder="Search" />
      <a href="/x">Details</a>
    </div>
  );
}
