/* Northwind Console: renders the sidebar and the data of the current page. */
(function () {
  "use strict";

  var params = new URLSearchParams(window.location.search);
  var variant = (params.get("gbxp") || "").split(":");
  var navB = variant[0] === "nav" && variant[1] === "B";
  var fixture = (document.querySelector('meta[name="gb-fixture"]') || {}).content || null;
  var page = document.body.getAttribute("data-page");

  var NAV = [
    { href: "/", label: "Dashboard", id: "dashboard", detail: "Fleet health at a glance" },
    { href: "/alerts", label: "Alerts", id: "alerts", detail: "Open and silenced alerts", count: true },
    { href: "/endpoints", label: "Endpoints", id: "endpoints", detail: "Registered probes" },
    { href: "/settings", label: "Settings", id: "settings", detail: "Workspace preferences" }
  ];

  function getJSON(url) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("GET " + url + " returned " + res.status);
      return res.json();
    });
  }

  function showError() {
    var box = document.querySelector(".error");
    if (box) box.setAttribute("data-show", "true");
  }

  function renderNav() {
    var list = document.querySelector(".nav");
    list.innerHTML = NAV.map(function (item) {
      var current = item.id === page;
      return (
        '<li><a href="' + item.href + '"' + (current ? ' aria-current="page"' : "") + ">" +
        item.label +
        (navB ? "<small>" + item.detail + "</small>" : "") +
        (item.count ? '<span class="count"></span>' : "") +
        "</a></li>"
      );
    }).join("");
    if (navB) document.querySelector(".sidebar").setAttribute("data-variant", "B");
  }

  function kpi(label, value, hint) {
    return (
      '<div class="kpi"><span class="label">' + label + '</span><span class="value">' + value +
      '</span><span class="hint">' + hint + "</span></div>"
    );
  }

  function renderDashboard(alerts, endpoints) {
    var critical = alerts.filter(function (a) { return a.severity === "critical"; }).length;
    var healthy = endpoints.filter(function (e) { return e.status === "healthy"; }).length;
    document.querySelector("#kpis").innerHTML =
      kpi("Active alerts", alerts.length, critical + " critical") +
      kpi("Healthy endpoints", healthy + " / " + endpoints.length, "probes answering") +
      kpi("Silenced", 2, "in the last 24 hours") +
      kpi("Policies", 9, "3 with notify rules");
    document.querySelector("#recent-alerts").innerHTML = alerts.slice(0, 5).map(function (a) {
      return (
        '<li><span><span class="sev ' + a.severity + '">' + a.severity + "</span> " + a.endpoint +
        '</span><span class="meta">' + a.policy + "</span></li>"
      );
    }).join("");
    document.querySelector("#health").innerHTML = endpoints.map(function (e) {
      return (
        '<tr><td><code>' + e.name + "</code></td><td>" + e.region + '</td><td><span class="status ' + e.status + '">' + e.status +
        "</span></td><td>" + e.latencyMs + " ms</td></tr>"
      );
    }).join("");
  }

  function renderAlerts(alerts) {
    var rows = document.querySelector("#alert-rows");
    var empty = document.querySelector("#alert-empty");
    if (fixture === "empty") alerts = [];
    rows.innerHTML = alerts.map(function (a) {
      return (
        '<tr><td><span class="sev ' + a.severity + '">' + a.severity + "</span></td><td><code>" + a.endpoint + "</code></td><td>" +
        a.policy + '</td><td><span class="status ' + a.state + '">' + a.state + "</span></td><td>" + a.age + "</td></tr>"
      );
    }).join("");
    empty.hidden = alerts.length > 0;
  }

  function renderEndpoints(endpoints) {
    document.querySelector("#endpoint-rows").innerHTML = endpoints.map(function (e) {
      return (
        '<tr><td><code>' + e.name + "</code></td><td>" + e.region + '</td><td><span class="status ' + e.status + '">' + e.status +
        "</span></td><td>" + e.lastCheck + '</td><td><button type="button" class="row-action" data-id="' + e.id + '" aria-label="Open ' + e.name + '">' +
        '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 3h7v7M13 3 6 10" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>' +
        '<span>Open</span></button></td></tr>'
      );
    }).join("");
  }

  function renderSettings() {
    var form = document.querySelector("#settings-form");
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      document.querySelector("#saved").hidden = false;
    });
  }

  renderNav();
  getJSON("/api/alerts.json")
    .then(function (alerts) {
      // the count slot is already there (1ch wide): filling it does not move anything
      document.querySelector(".nav .count").textContent = String(alerts.length);
      if (page === "dashboard") return getJSON("/api/endpoints.json").then(function (endpoints) { renderDashboard(alerts, endpoints); });
      if (page === "alerts") return renderAlerts(alerts);
      if (page === "endpoints") return getJSON("/api/endpoints.json").then(renderEndpoints);
      if (page === "settings") return renderSettings();
      return null;
    })
    .catch(function (err) {
      console.error(err.message);
      showError();
    });
})();
