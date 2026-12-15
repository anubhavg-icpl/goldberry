export function Row({ onClose, item }) {
  return (
    <div>
      <button onClick={onClose}>×</button>
      <img src="/a.png" width="16" height="16" />
      <input id="q" placeholder="Search" />
      <a href="/x">Details</a>
    </div>
  );
}
