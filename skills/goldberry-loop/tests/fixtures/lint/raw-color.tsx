export function Palette() {
  return (
    <div>
      <p style={{ color: "#1f5fd0", background: "#ffffff" }}>token colour (lower-case hex) and a raw white</p>
      <a href="#accent">anchor, not a colour</a>
      <svg><linearGradient id="g"><stop stopColor="#1F5FD0" /><stop stopColor="hsl(217, 91%, 60%)" /></linearGradient></svg>
      <p style={{ boxShadow: "0 1px 2px rgba(15, 20, 26, 0.5), 0 0 0 1px rgb(1, 2, 3)" }}>overlay token plus a raw rgb</p>
    </div>
  );
}
