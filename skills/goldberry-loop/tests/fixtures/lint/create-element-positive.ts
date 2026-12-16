import React, { createElement } from "react";
// React.createElement code: every attribute rule reads the props object as it reads JSX attributes
export function CallPage({ go, Button }) {
  return createElement("main", { className: "select-none" },
    createElement("h1", { className: "text-8xl" }, "Invoices"),
    createElement("h3", null, "Overdue"),
    createElement("img", { src: "/a.png", width: 8, height: 8 }),
    React.createElement("img", { src: "/b.png", alt: "Logo" }),
    createElement("button", { type: "button" }, createElement("svg", { "aria-hidden": "true" }, createElement("path", { d: "M0 0" }))),
    createElement("div", { tabIndex: 2 }),
    createElement("input", { placeholder: "Search" }),
    createElement("div", { onClick: go }, "row"),
    createElement("span", { role: "button", onClick: go }, "open"),
    createElement("input", { id: "amount", "aria-label": "Amount", className: "text-sm" }),
    createElement("svg", { viewBox: "0 0 8 8" }, createElement("path", { fill: "#ff0000", d: "M0 0" })),
    createElement(Button, { variant: "primary" }, "Click here"),
  );
}
