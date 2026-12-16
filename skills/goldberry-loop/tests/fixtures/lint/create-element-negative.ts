import React, { createElement } from "react";
// the same elements done right, in React.createElement form: nothing fires
export function CleanCallPage({ go, close, props, Button }) {
  const node = document.createElement("img");
  return createElement("main", { className: "bg-surface" },
    createElement("h1", null, "Invoices"),
    createElement("h2", null, "Overdue"),
    createElement("img", { src: "/a.png", alt: "Chart", width: 8, height: 8 }),
    createElement("button", { type: "button", "aria-label": "Close", onClick: close }, createElement("svg", { "aria-hidden": "true" }, createElement("path", { d: "M0 0" }))),
    createElement("div", { tabIndex: 0, role: "button", onClick: go, onKeyDown: go }, "row"),
    createElement("label", { htmlFor: "q" }, "Search"),
    createElement("input", { id: "q", placeholder: "Invoice number" }),
    createElement("div", { "aria-hidden": "true", onClick: close }),
    createElement("div", { ...props, onClick: go }),
    createElement("input", { id: "amount", "aria-label": "Amount", className: "text-base" }),
    createElement("svg", { viewBox: "0 0 8 8" }, createElement("path", { fill: "currentColor", d: "M0 0" })),
    React.createElement(Button, { variant: "primary" }, "Save draft"),
  );
}
