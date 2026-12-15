export function Row({ onClose, item }) {
  return (
    <div>
      <button aria-labelledby="close-text" onClick={onClose}>×</button>
      <span id="close-text">Close</span>
      <img src="/a.png" alt="Logo" width="16" height="16" />
      <label htmlFor="q">Search</label>
      <input id="q" placeholder="Search" />
      <a href="/x">Details</a>
    </div>
  );
}
