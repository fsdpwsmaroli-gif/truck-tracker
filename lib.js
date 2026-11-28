/* Pure helper functions: formatting, validation and report maths.
   No network or page code in here, so it can be tested on its own. */
(function () {
  "use strict";
  const L = {};

  L.COMMODITIES = ["wheat", "rice"];
  L.KINDS = ["hub", "spoke", "railhead"];

  L.esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };

  L.title = function (s) {
    s = String(s || "");
    return s.charAt(0).toUpperCase() + s.slice(1);
  };

  L.normTruck = function (s) {
    return String(s || "").toUpperCase().replace(/[\s-]/g, "");
  };

  // today's date in the user's own time zone, as YYYY-MM-DD
  L.today = function () {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };

  L.isDate = function (s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return false;
    const d = new Date(s + "T00:00:00Z");
    return !isNaN(d) && d.toISOString().slice(0, 10) === s;
  };

  L.days = function (a, b) {
    return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
  };

  // blank -> null; otherwise a number >= 0; NaN if invalid
  L.parseNum = function (s) {
    s = String(s == null ? "" : s).replace(/,/g, "").trim();
    if (s === "") return null;
    const v = Number(s);
    return isFinite(v) && v >= 0 && v < 1e9 ? v : NaN;
  };

  // blank -> null; otherwise a whole number >= 0; NaN if invalid
  L.parseBags = function (s) {
    s = String(s == null ? "" : s).replace(/,/g, "").trim();
    if (s === "") return null;
    if (!/^\d+$/.test(s)) return NaN;
    const v = Number(s);
    return v < 1e9 ? v : NaN;
  };

  L.numval = function (v) {
    return v == null ? "" : String(Math.round(v * 100) / 100);
  };
  L.fmt = function (v, nd) {
    return v == null ? "-" : Number(v).toFixed(nd == null ? 1 : nd);
  };
  L.bagsFmt = function (v) {
    return v == null ? "-" : Number(v).toLocaleString("en-IN");
  };
  L.kmpl = function (km, diesel) {
    return km != null && diesel != null && diesel > 0 ? km / diesel : null;
  };
  L.round = function (v, nd) {
    return v == null ? null : Math.round(v * Math.pow(10, nd)) / Math.pow(10, nd);
  };

  L.centreLabel = function (c) {
    const extra = c.kind === "hub" ? " (hub)" : c.kind === "railhead" ? " (railhead)" : "";
    return c.name + " - " + c.district + extra;
  };

  // Attach centre names to trips so reports can group by them.
  L.enrich = function (trips, centres) {
    const m = {};
    centres.forEach(function (c) { m[c.id] = c; });
    return trips.map(function (t) {
      const o = m[t.origin_id] || { name: "?", district: "?" };
      const d = m[t.dest_id] || { name: "?", district: "?" };
      return Object.assign({}, t, {
        origin: o.name, origin_district: o.district, dest: d.name, dest_district: d.district
      });
    });
  };

  // Averages for a non-empty list of completed trips.
  L.tripStats = function (rs) {
    const d = rs.map(function (r) { return L.days(r.dispatch_date, r.unload_date); });
    const kms = rs.filter(function (r) { return r.km != null; }).map(function (r) { return r.km; });
    const dl = rs.filter(function (r) { return r.diesel != null; }).map(function (r) { return r.diesel; });
    const both = rs.filter(function (r) { return r.km != null && r.diesel != null && r.diesel > 0; });
    const tl = both.reduce(function (a, r) { return a + r.diesel; }, 0);
    const tk = both.reduce(function (a, r) { return a + r.km; }, 0);
    const bg = rs.filter(function (r) { return r.bags != null; }).map(function (r) { return r.bags; });
    const sum = function (a) { return a.reduce(function (x, y) { return x + y; }, 0); };
    return {
      n: rs.length,
      avg_days: sum(d) / d.length,
      min: Math.min.apply(null, d),
      max: Math.max.apply(null, d),
      avg_km: kms.length ? sum(kms) / kms.length : null,
      avg_diesel: dl.length ? sum(dl) / dl.length : null,
      kmpl: tl ? tk / tl : null,
      bags: bg.length ? sum(bg) : null,
      n_km: kms.length,
      n_diesel: dl.length
    };
  };

  L.group = function (rows, keyFn) {
    const g = {};
    rows.forEach(function (r) {
      const k = keyFn(r);
      (g[k] = g[k] || []).push(r);
    });
    return g;
  };

  const comm = function (r) { return L.title(r.commodity || "not recorded"); };

  L.GROUPS = [
    ["By destination district", function (r) { return r.dest_district; }],
    ["By destination centre", function (r) { return r.dest + " (" + r.dest_district + ")"; }],
    ["By route (from to)", function (r) { return r.origin + " to " + r.dest; }],
    ["Own vs hired", function (r) { return L.title(r.ownership); }],
    ["Destination district and own/hired", function (r) { return r.dest_district + " / " + L.title(r.ownership); }],
    ["Destination centre and own/hired", function (r) { return r.dest + " / " + L.title(r.ownership); }],
    ["By commodity", comm],
    ["Commodity and own/hired", function (r) { return comm(r) + " / " + L.title(r.ownership); }],
    ["Destination centre and commodity", function (r) { return r.dest + " / " + comm(r); }],
    ["By truck", function (r) { return r.truck; }]
  ];

  L.sortedKeys = function (g) {
    return Object.keys(g).sort(function (a, b) { return a.localeCompare(b); });
  };

  L.friendlyError = function (e) {
    const msg = (e && e.message) || String(e);
    if (e && e.code === "23505" && /one_open/.test(msg)) return "That truck is still on another trip. Mark that trip unloaded first.";
    if (e && e.code === "23505") return "That already exists.";
    if (e && e.code === "23503") return "That is still in use, so it cannot be deleted.";
    if (e && e.code === "23514") return "One of the values is not allowed (check the dates and numbers).";
    if (e && (e.code === "42501" || /row-level security|permission denied/i.test(msg))) return "You do not have permission to do that.";
    return msg;
  };

  if (typeof module !== "undefined" && module.exports) module.exports = L;
  else window.TT = L;
})();
