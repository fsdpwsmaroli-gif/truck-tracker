/* Truck Transit Tracker - the web app. Talks straight to Supabase from the browser.
   Who may read or change data is decided by the security rules in supabase/schema.sql,
   not by this file. */
(function () {
  "use strict";
  const T = window.TT;
  const esc = T.esc;
  const cfg = window.APP_CONFIG || {};
  const root = document.getElementById("app");

  let sb = null;        // Supabase client
  let session = null;   // signed-in session
  let profile = null;   // { id, email, role }
  let flash = { msg: "", err: "" };
  let authMode = "login";
  let routeId = 0;
  let lastReport = null;

  // ---------- small helpers ----------

  function setFlash(msg, err) { flash = { msg: msg || "", err: err || "" }; }

  function takeFlash() {
    const h = (flash.err ? "<div class='err flashbox'>" + esc(flash.err) + "</div>" : "") +
              (flash.msg ? "<div class='ok flashbox'>" + esc(flash.msg) + "</div>" : "");
    flash = { msg: "", err: "" };
    return h;
  }

  // Show a message at the top without redrawing the page (keeps what the user typed).
  function banner(kind, text) {
    const main = document.getElementById("main");
    if (!main) return;
    main.querySelectorAll(".flashbox").forEach(function (n) { n.remove(); });
    main.insertAdjacentHTML("afterbegin", "<div class='" + kind + " flashbox'>" + esc(text) + "</div>");
    window.scrollTo(0, 0);
  }
  const fail = function (text) { banner("err", text); };

  function tag(ownership) { return "<span class='tag " + esc(ownership) + "'>" + esc(T.title(ownership)) + "</span>"; }
  function commTag(c) { return c ? "<span class='tag " + esc(c) + "'>" + esc(T.title(c)) + "</span>" : "<span class='muted'>-</span>"; }

  function commoditySelect(cur) {
    return "<select name='commodity'><option value=''>-</option>" +
      T.COMMODITIES.map(function (c) {
        return "<option value='" + c + "'" + (c === cur ? " selected" : "") + ">" + T.title(c) + "</option>";
      }).join("") + "</select>";
  }

  function centreOptions(centres, selectedIndex) {
    return centres.map(function (c, i) {
      return "<option value='" + c.id + "'" + (i === selectedIndex ? " selected" : "") + ">" + esc(T.centreLabel(c)) + "</option>";
    }).join("");
  }

  function sortCentres(list) {
    const rank = { hub: 0, spoke: 1, railhead: 2 };
    return list.slice().sort(function (a, b) {
      return (rank[a.kind] - rank[b.kind]) || a.district.localeCompare(b.district) || a.name.localeCompare(b.name);
    });
  }

  // ---------- data access ----------

  async function fetchAll(table, cols, orderCol) {
    let all = [], from = 0;
    const step = 1000;
    for (;;) {
      const r = await sb.from(table).select(cols).order(orderCol, { ascending: true }).range(from, from + step - 1);
      if (r.error) throw r.error;
      all = all.concat(r.data);
      if (r.data.length < step) break;
      from += step;
    }
    return all;
  }
  const getCentres = function () { return fetchAll("centres", "*", "id"); };
  const getTrips = function () { return fetchAll("trips", "*", "id"); };

  // ---------- sign in / sign up ----------

  function setupMessage() {
    root.innerHTML = "<div class='auth'><h1>Truck Transit Tracker</h1><section><h2>Setup needed</h2>" +
      "<p>Open <b>config.js</b> and paste in your Supabase URL and key, then reload this page. " +
      "Steps are in the README.</p></section></div>";
  }

  function authScreen(message, isErr) {
    const signup = authMode === "signup";
    root.innerHTML =
      "<div class='auth'><h1>Truck Transit Tracker</h1><section>" +
      (message ? "<div class='" + (isErr ? "err" : "ok") + "'>" + esc(message) + "</div>" : "") +
      "<h2>" + (signup ? "Create account" : "Sign in") + "</h2>" +
      "<form data-form='auth'>" +
      "<div><label>Email</label><input type='email' name='email' required autocomplete='username'></div>" +
      "<div><label>Password" + (signup ? " (at least 8 characters)" : "") + "</label>" +
      "<input type='password' name='password' required minlength='" + (signup ? 8 : 1) + "' autocomplete='" + (signup ? "new-password" : "current-password") + "'></div>" +
      "<button>" + (signup ? "Create account" : "Sign in") + "</button></form>" +
      "<p>" + (signup
        ? "Have an account? <a data-act='toggleauth'>Sign in</a>"
        : "New here? <a data-act='toggleauth'>Create an account</a>") + "</p>" +
      (signup ? "<p class='muted'>New accounts can see nothing until an admin approves them.</p>" : "") +
      "</section></div>";
  }

  function pendingScreen() {
    root.innerHTML =
      "<div class='auth'><h1>Truck Transit Tracker</h1><section><h2>Waiting for approval</h2>" +
      "<p>You are signed in as <b>" + esc(session.user.email) + "</b>.</p>" +
      "<p>An admin must approve your account before you can see any data. Ask them, then press the button below.</p>" +
      "<p><button data-act='recheck'>Check again</button></p>" +
      "<p><a data-act='signout'>Sign out</a></p></section></div>";
  }

  function fatalScreen(text) {
    root.innerHTML = "<div class='auth'><h1>Truck Transit Tracker</h1><section><div class='err'>" + esc(text) +
      "</div><p><a data-act='signout'>Sign out</a></p></section></div>";
  }

  async function boot() {
    const r = await sb.auth.getSession();
    session = r.data && r.data.session;
    profile = null;
    if (!session) return authScreen();
    const p = await sb.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
    if (p.error) return fatalScreen("Could not load your account: " + T.friendlyError(p.error));
    if (!p.data) return fatalScreen("Your account has no profile yet. Ask the admin for help.");
    profile = p.data;
    if (profile.role === "pending") return pendingScreen();
    route();
  }

  // ---------- page frame and routing ----------

  function shell(inner, path, flashHtml) {
    const admin = profile.role === "admin";
    const links = [["/", "Entry"], ["/trips", "All trips"], ["/report", "Report"], ["/centres", "Centres"]];
    if (admin) links.push(["/users", "Users"]);
    root.innerHTML =
      "<header><b>Truck Transit Tracker</b><nav>" +
      links.map(function (l) {
        return "<a href='#" + l[0] + "'" + (l[0] === path ? " class='on'" : "") + ">" + l[1] + "</a>";
      }).join("") +
      "</nav><span class='who'>" + esc(profile.email || session.user.email) + " (" + esc(profile.role) + ") " +
      "<button class='link' data-act='signout'>Sign out</button></span></header>" +
      "<main id='main'>" + (flashHtml || "") + inner + "</main>";
  }

  async function route() {
    if (!profile) return;
    const my = ++routeId;
    const h = location.hash.replace(/^#/, "") || "/";
    const parts = h.split("?");
    const path = parts[0];
    const q = new URLSearchParams(parts[1] || "");
    const pages = { "/": pageEntry, "/trips": pageTrips, "/report": pageReport, "/centres": pageCentres, "/users": pageUsers };
    const fn = pages[path] || pageEntry;
    const fl = takeFlash();
    shell("<section><p class='muted'>Loading...</p></section>", pages[path] ? path : "/", fl);
    try {
      let out = await fn(q);
      if (my !== routeId) return;
      const after = typeof out === "object" ? out.after : null;
      if (typeof out === "object") out = out.html;
      document.getElementById("main").innerHTML = fl + out;
      if (after) after();
    } catch (e) {
      console.error(e);
      if (my !== routeId) return;
      document.getElementById("main").innerHTML = fl + "<section><div class='err'>Could not load this page: " +
        esc(T.friendlyError(e)) + "</div></section>";
    }
  }

  // ---------- pages ----------

  async function pageEntry() {
    const today = T.today();
    const rc = await Promise.all([
      getCentres(),
      sb.from("trips").select("*").is("unload_date", null).order("dispatch_date", { ascending: true }),
      sb.from("trips").select("truck,ownership").order("id", { ascending: false }).limit(3000)
    ]);
    const centres = sortCentres(rc[0]);
    if (rc[1].error) throw rc[1].error;
    if (rc[2].error) throw rc[2].error;
    if (centres.length < 2) {
      return "<section><h2>Set up first</h2><p>Add your hub and spoke centres on the " +
        "<a href='#/centres'>Centres</a> page, then come back here to enter trips.</p></section>";
    }
    const known = {};
    rc[2].data.forEach(function (r) { if (!(r.truck in known)) known[r.truck] = r.ownership; });
    const trucks = Object.keys(known).sort().map(function (t) { return "<option value='" + esc(t) + "'>"; }).join("");

    const form =
      "<section><h2>New dispatch</h2><form data-form='dispatch'><div class='grid'>" +
      "<div><label>Truck number</label><input name='truck' id='truck' list='trucks' required autocomplete='off'>" +
      "<datalist id='trucks'>" + trucks + "</datalist></div>" +
      "<div><label>Own / Hired</label><select name='ownership' id='own'><option value='own'>Own</option><option value='hired'>Hired</option></select></div>" +
      "<div><label>Commodity</label><select name='commodity' required><option value=''>-- select --</option>" +
      "<option value='wheat'>Wheat</option><option value='rice'>Rice</option></select></div>" +
      "<div><label>Bags</label><input type='number' name='bags' min='1' step='1' required></div>" +
      "<div><label>From</label><select name='origin_id'>" + centreOptions(centres, 0) + "</select></div>" +
      "<div><label>To</label><select name='dest_id'>" + centreOptions(centres, 1) + "</select></div>" +
      "<div><label>Dispatch date</label><input type='date' name='dispatch_date' value='" + today + "' required></div>" +
      "<div><label>Unload date (empty if still on the way)</label><input type='date' name='unload_date'></div>" +
      "<div><label>Distance (km, optional)</label><input type='number' name='km' min='0' step='any'></div>" +
      "<div><label>Diesel (litres, optional)</label><input type='number' name='diesel' min='0' step='any'></div>" +
      "<div><button>Save trip</button></div></div></form></section>";

    const open = T.enrich(rc[1].data, centres);
    let openHtml;
    if (open.length) {
      openHtml = "<table><tr><th>Trip</th><th>Truck</th><th>Type</th><th>Commodity</th><th class='num'>Bags</th><th>Route</th><th>Sent</th>" +
        "<th class='num'>Days so far</th><th>Mark unloaded</th></tr>" +
        open.map(function (r) {
          const sofar = Math.max(0, T.days(r.dispatch_date, today));
          return "<tr data-id='" + r.id + "' data-truck='" + esc(r.truck) + "' data-dispatch='" + esc(r.dispatch_date) + "'>" +
            "<td>#" + r.id + "</td><td>" + esc(r.truck) + "</td><td>" + tag(r.ownership) + "</td><td>" + commTag(r.commodity) + "</td>" +
            "<td class='num'>" + T.bagsFmt(r.bags) + "</td><td>" + esc(r.origin) + " &rarr; " + esc(r.dest) + "</td><td>" + esc(r.dispatch_date) + "</td>" +
            "<td class='num'>" + sofar + "</td><td><div class='row'>" +
            "<input type='date' name='unload_date' value='" + today + "' min='" + esc(r.dispatch_date) + "'>" +
            "<input type='number' name='km' value='" + T.numval(r.km) + "' min='0' step='any' placeholder='km'>" +
            "<input type='number' name='diesel' value='" + T.numval(r.diesel) + "' min='0' step='any' placeholder='diesel L'>" +
            "<button class='small' data-act='unload'>Unloaded</button></div></td></tr>";
        }).join("") + "</table>";
    } else {
      openHtml = "<p class='muted'>No trucks on the way.</p>";
    }

    return {
      html: form + "<section><h2>On the way (" + open.length + ")</h2>" + openHtml + "</section>",
      after: function () {
        const t = document.getElementById("truck"), o = document.getElementById("own");
        t.addEventListener("input", function () {
          const k = T.normTruck(t.value);
          if (known[k]) o.value = known[k];
        });
        t.dataset.known = JSON.stringify(known);
      }
    };
  }

  async function pageTrips(q) {
    const search = T.normTruck(q.get("truck") || "").replace(/[%_\\]/g, "");
    let qy = sb.from("trips").select("*").order("id", { ascending: false }).limit(300);
    if (search) qy = qy.ilike("truck", "%" + search + "%");
    const rc = await Promise.all([qy, getCentres()]);
    if (rc[0].error) throw rc[0].error;
    const rows = T.enrich(rc[0].data, rc[1]);
    const today = T.today();
    const admin = profile.role === "admin";
    const searchForm = "<form class='row' data-form='tripsearch'><input name='truck' placeholder='Search truck number' value='" +
      esc(q.get("truck") || "") + "'><button>Search</button></form><br>";
    if (!rows.length) {
      return "<section><h2>All trips</h2>" + searchForm + "<p class='muted'>No trips found.</p></section>";
    }
    const body = rows.map(function (r) {
      const d = r.unload_date ? String(T.days(r.dispatch_date, r.unload_date))
        : Math.max(0, T.days(r.dispatch_date, today)) + "+ (on the way)";
      return "<tr data-id='" + r.id + "'><td>#" + r.id + "</td><td>" + esc(r.truck) + "</td><td>" + tag(r.ownership) + "</td>" +
        "<td>" + commoditySelect(r.commodity) + "</td>" +
        "<td><input type='number' name='bags' value='" + T.numval(r.bags) + "' min='0' step='1'></td>" +
        "<td>" + esc(r.origin + " (" + r.origin_district + ")") + "</td><td>" + esc(r.dest + " (" + r.dest_district + ")") + "</td>" +
        "<td>" + esc(r.dispatch_date) + "</td><td>" + esc(r.unload_date || "-") + "</td><td class='num'>" + esc(d) + "</td>" +
        "<td><input type='number' name='km' value='" + T.numval(r.km) + "' min='0' step='any'></td>" +
        "<td><input type='number' name='diesel' value='" + T.numval(r.diesel) + "' min='0' step='any'></td>" +
        "<td class='num'>" + T.fmt(T.kmpl(r.km, r.diesel), 2) + "</td>" +
        "<td><div class='row'><button class='small' data-act='savetrip'>Save</button>" +
        (admin ? "<button class='danger' data-act='deltrip' data-confirm='Delete trip #" + r.id + "?'>Delete</button>" : "") +
        "</div></td></tr>";
    }).join("");
    return "<section><h2>All trips</h2>" + searchForm +
      "<table><tr><th>Trip</th><th>Truck</th><th>Type</th><th>Commodity</th><th>Bags</th><th>From</th><th>To</th>" +
      "<th>Sent</th><th>Unloaded</th><th class='num'>Days</th><th>Km</th><th>Diesel (L)</th><th class='num'>Km/L</th><th></th></tr>" +
      body + "</table><p class='muted'>Showing the latest 300 trips. Edit commodity, bags, km or diesel in a row and click Save.</p></section>";
  }

  function groupTable(title, groups) {
    const keys = T.sortedKeys(groups);
    if (!keys.length) return "";
    const lines = keys.map(function (k) {
      const s = T.tripStats(groups[k]);
      return "<tr><td>" + esc(k) + "</td><td class='num'>" + s.n + "</td><td class='num'>" + s.avg_days.toFixed(1) +
        "</td><td class='num'>" + s.min + "</td><td class='num'>" + s.max + "</td><td class='num'>" + T.fmt(s.avg_km) +
        "</td><td class='num'>" + T.fmt(s.avg_diesel) + "</td><td class='num'>" + T.fmt(s.kmpl, 2) +
        "</td><td class='num'>" + T.bagsFmt(s.bags) + "</td></tr>";
    }).join("");
    return "<section><h2>" + esc(title) + "</h2><table><tr><th></th><th class='num'>Trips</th><th class='num'>Avg days</th>" +
      "<th class='num'>Min</th><th class='num'>Max</th><th class='num'>Avg km</th><th class='num'>Avg diesel (L)</th>" +
      "<th class='num'>Km per litre</th><th class='num'>Total bags</th></tr>" + lines + "</table></section>";
  }

  async function pageReport(q) {
    const frm = T.isDate(q.get("from")) ? q.get("from") : "";
    const to = T.isDate(q.get("to")) ? q.get("to") : "";
    const rc = await Promise.all([getTrips(), getCentres()]);
    let rows = T.enrich(rc[0], rc[1]);
    if (frm) rows = rows.filter(function (r) { return r.dispatch_date >= frm; });
    if (to) rows = rows.filter(function (r) { return r.dispatch_date <= to; });
    const done = rows.filter(function (r) { return r.unload_date; });
    const waiting = rows.filter(function (r) { return !r.unload_date; });
    const today = T.today();
    lastReport = { rows: rows, frm: frm, to: to };

    const filt = "<section><form class='row' data-form='reportfilter'>" +
      "<label>Dispatched from</label><input type='date' name='from' value='" + esc(frm) + "'>" +
      "<label>to</label><input type='date' name='to' value='" + esc(to) + "'>" +
      "<button>Apply</button><a href='#/report'>Clear</a> " +
      "<button type='button' class='small' data-act='exportxlsx'>Download Excel</button></form></section>";
    if (!done.length) {
      return filt + "<section><p class='muted'>No completed trips in this period yet. On the way: " + waiting.length + ".</p></section>";
    }
    const s = T.tripStats(done);
    const summary = "<section><h2>Overall average</h2><table><tr><th class='num'>Completed trips</th><th class='num'>Avg days</th>" +
      "<th class='num'>Avg km</th><th class='num'>Avg diesel (L)</th><th class='num'>Km per litre</th><th class='num'>Total bags</th>" +
      "<th class='num'>On the way</th></tr><tr><td class='num'>" + s.n + "</td><td class='num'>" + s.avg_days.toFixed(1) +
      "</td><td class='num'>" + T.fmt(s.avg_km) + "</td><td class='num'>" + T.fmt(s.avg_diesel) + "</td><td class='num'>" +
      T.fmt(s.kmpl, 2) + "</td><td class='num'>" + T.bagsFmt(s.bags) + "</td><td class='num'>" + waiting.length + "</td></tr></table>" +
      "<p class='muted'>Km average uses the " + s.n_km + " trip(s) that have km entered, diesel the " + s.n_diesel +
      " trips that have diesel entered. Km per litre = total km divided by total diesel, on trips that have both.</p></section>";
    let html = filt + summary + T.GROUPS.map(function (g) { return groupTable(g[0], T.group(done, g[1])); }).join("");
    if (waiting.length) {
      waiting.sort(function (a, b) { return a.dispatch_date.localeCompare(b.dispatch_date); });
      html += "<section><h2>Still on the way</h2><table><tr><th>Truck</th><th>Type</th><th>Commodity</th><th class='num'>Bags</th>" +
        "<th>Going to</th><th class='num'>Days so far</th></tr>" +
        waiting.map(function (r) {
          return "<tr><td>" + esc(r.truck) + "</td><td>" + tag(r.ownership) + "</td><td>" + commTag(r.commodity) + "</td><td class='num'>" +
            T.bagsFmt(r.bags) + "</td><td>" + esc(r.dest) + "</td><td class='num'>" + Math.max(0, T.days(r.dispatch_date, today)) + "+</td></tr>";
        }).join("") + "</table></section>";
    }
    return html;
  }

  async function pageCentres() {
    const rc = await Promise.all([getCentres(), fetchAll("trips", "origin_id,dest_id", "id")]);
    const centres = rc[0].slice().sort(function (a, b) {
      return a.district.localeCompare(b.district) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
    });
    const used = {};
    rc[1].forEach(function (t) {
      used[t.origin_id] = (used[t.origin_id] || 0) + 1;
      used[t.dest_id] = (used[t.dest_id] || 0) + 1;
    });
    const admin = profile.role === "admin";
    const districts = Array.from(new Set(centres.map(function (c) { return c.district; }))).sort();
    const form = "<section><h2>Add centre</h2><form data-form='addcentre'><div class='grid'>" +
      "<div><label>Centre name</label><input name='name' required></div>" +
      "<div><label>District</label><input name='district' list='districts' required><datalist id='districts'>" +
      districts.map(function (d) { return "<option value='" + esc(d) + "'>"; }).join("") + "</datalist></div>" +
      "<div><label>Type</label><select name='kind'><option value='spoke'>Spoke centre</option><option value='hub'>Hub</option>" +
      "<option value='railhead'>Railhead (grain pickup)</option></select></div>" +
      "<div><button>Add centre</button></div></div></form></section>";
    let table = "";
    if (centres.length) {
      table = "<section><h2>Centres</h2><table><tr><th>Name</th><th>District</th><th>Type</th><th class='num'>Trips</th><th></th></tr>" +
        centres.map(function (c) {
          const n = used[c.id] || 0;
          const act = admin && n === 0
            ? "<button class='danger' data-act='delcentre' data-id='" + c.id + "' data-confirm='Delete this centre?'>Delete</button>"
            : (n ? "<span class='muted'>in use</span>" : "");
          return "<tr><td>" + esc(c.name) + "</td><td>" + esc(c.district) + "</td><td>" + esc(T.title(c.kind)) + "</td><td class='num'>" + n +
            "</td><td>" + act + "</td></tr>";
        }).join("") + "</table></section>";
    }
    return form + table;
  }

  async function pageUsers() {
    if (profile.role !== "admin") return "<section><div class='err'>Only admins can see this page.</div></section>";
    const r = await sb.from("profiles").select("*").order("created_at", { ascending: true });
    if (r.error) throw r.error;
    const rank = { pending: 0, staff: 1, admin: 2 };
    const list = r.data.slice().sort(function (a, b) { return rank[a.role] - rank[b.role]; });
    const rows = list.map(function (u) {
      const me = u.id === profile.id;
      return "<tr data-id='" + esc(u.id) + "'><td>" + esc(u.email || "") + (me ? " <span class='muted'>(you)</span>" : "") + "</td><td>" +
        "<select name='role'" + (me ? " disabled" : "") + ">" +
        ["pending", "staff", "admin"].map(function (x) {
          return "<option value='" + x + "'" + (x === u.role ? " selected" : "") + ">" + T.title(x) + "</option>";
        }).join("") + "</select></td><td>" + esc((u.created_at || "").slice(0, 10)) + "</td><td>" +
        (me ? "" : "<button class='small' data-act='saverole'>Save</button>") + "</td></tr>";
    }).join("");
    return "<section><h2>Users</h2><table><tr><th>Email</th><th>Role</th><th>Joined</th><th></th></tr>" + rows + "</table>" +
      "<p class='muted'><b>Pending</b> = cannot see anything yet. <b>Staff</b> = can add and edit trips and centres. " +
      "<b>Admin</b> = staff, plus delete trips and centres and manage users.</p></section>";
  }

  // ---------- Excel export ----------

  function exportXlsx() {
    if (!lastReport || typeof XLSX === "undefined") return fail("Excel export is not available right now.");
    const rows = lastReport.rows, frm = lastReport.frm, to = lastReport.to;
    const today = T.today();
    const trips = [["Trip", "Truck", "Own/Hired", "Commodity", "Bags", "From", "From district", "To", "To district",
      "Dispatch date", "Unload date", "Days", "Status", "Km", "Diesel (L)", "Km per litre"]];
    rows.forEach(function (r) {
      const done = !!r.unload_date;
      trips.push([r.id, r.truck, T.title(r.ownership), T.title(r.commodity || ""), r.bags, r.origin, r.origin_district, r.dest,
        r.dest_district, r.dispatch_date, r.unload_date || "",
        done ? T.days(r.dispatch_date, r.unload_date) : Math.max(0, T.days(r.dispatch_date, today)),
        done ? "Unloaded" : "On the way (days so far)", r.km, r.diesel, T.round(T.kmpl(r.km, r.diesel), 2)]);
    });
    const done = rows.filter(function (r) { return r.unload_date; });
    const period = !(frm || to) ? "All dates" : "Dispatched " + (frm || "start") + " to " + (to || "today");
    const rep = [["Transit report", period], ["Completed trips", done.length]];
    if (done.length) {
      const s = T.tripStats(done);
      rep.push(["Average days", T.round(s.avg_days, 1)], ["Average km", T.round(s.avg_km, 1)],
        ["Average diesel (L)", T.round(s.avg_diesel, 1)], ["Km per litre", T.round(s.kmpl, 2)], ["Total bags", s.bags]);
    }
    rep.push(["On the way", rows.length - done.length], []);
    T.GROUPS.forEach(function (g) {
      const grp = T.group(done, g[1]);
      const keys = T.sortedKeys(grp);
      if (!keys.length) return;
      rep.push([g[0]], ["", "Trips", "Avg days", "Min", "Max", "Avg km", "Avg diesel (L)", "Km per litre", "Total bags"]);
      keys.forEach(function (k) {
        const s = T.tripStats(grp[k]);
        rep.push([k, s.n, T.round(s.avg_days, 1), s.min, s.max, T.round(s.avg_km, 1), T.round(s.avg_diesel, 1), T.round(s.kmpl, 2), s.bags]);
      });
      rep.push([]);
    });
    const wb = XLSX.utils.book_new();
    [["Report", rep], ["Trips", trips]].forEach(function (p) {
      const ws = XLSX.utils.aoa_to_sheet(p[1]);
      const widths = [];
      p[1].forEach(function (row) {
        row.forEach(function (v, i) { widths[i] = Math.max(widths[i] || 9, Math.min(String(v == null ? "" : v).length + 2, 42)); });
      });
      ws["!cols"] = widths.map(function (w) { return { wch: w }; });
      XLSX.utils.book_append_sheet(wb, ws, p[0]);
    });
    XLSX.writeFile(wb, "transit-report-" + today + ".xlsx");
  }

  // ---------- form submissions ----------

  const forms = {};

  forms.auth = async function (f) {
    const d = new FormData(f);
    const email = String(d.get("email")).trim(), password = String(d.get("password"));
    if (authMode === "signup") {
      const r = await sb.auth.signUp({ email: email, password: password });
      if (r.error) return authScreen(r.error.message, true);
      if (r.data.session) return boot();
      authMode = "login";
      return authScreen("Account created. Check your email to confirm it, then sign in.", false);
    }
    const r = await sb.auth.signInWithPassword({ email: email, password: password });
    if (r.error) return authScreen(r.error.message, true);
    return boot();
  };

  forms.dispatch = async function (f) {
    const d = new FormData(f);
    const truck = T.normTruck(d.get("truck"));
    if (!truck) return fail("Enter the truck number.");
    const own = d.get("ownership");
    if (own !== "own" && own !== "hired") return fail("Pick Own or Hired.");
    const o = parseInt(d.get("origin_id"), 10), dst = parseInt(d.get("dest_id"), 10);
    if (!o || !dst) return fail("Pick the From and To centres.");
    if (o === dst) return fail("From and To are the same centre.");
    const dd = d.get("dispatch_date");
    if (!T.isDate(dd)) return fail("Enter a valid dispatch date.");
    const km = T.parseNum(d.get("km")), diesel = T.parseNum(d.get("diesel"));
    if (Number.isNaN(km) || Number.isNaN(diesel)) return fail("Km and diesel must be numbers (0 or more).");
    const commodity = d.get("commodity");
    if (T.COMMODITIES.indexOf(commodity) < 0) return fail("Pick the commodity (Wheat or Rice).");
    const bags = T.parseBags(d.get("bags"));
    if (!bags) return fail("Enter the number of bags (a whole number, 1 or more).");
    let ud = d.get("unload_date") || null;
    if (ud) {
      if (!T.isDate(ud)) return fail("Unload date is not a valid date.");
      if (ud < dd) return fail("Unload date cannot be before the dispatch date.");
    } else {
      const op = await sb.from("trips").select("id").eq("truck", truck).is("unload_date", null).limit(1);
      if (op.error) return fail(T.friendlyError(op.error));
      if (op.data.length) return fail(truck + " is still on trip #" + op.data[0].id + ". Mark that trip unloaded first.");
    }
    const pv = await sb.from("trips").select("ownership").eq("truck", truck).order("id", { ascending: false }).limit(1);
    const r = await sb.from("trips").insert({
      truck: truck, ownership: own, origin_id: o, dest_id: dst, dispatch_date: dd, unload_date: ud,
      km: km, diesel: diesel, commodity: commodity, bags: bags
    }).select().single();
    if (r.error) return fail(T.friendlyError(r.error));
    let msg = "Saved trip #" + r.data.id + " for " + truck + ": " + T.bagsFmt(bags) + " bags of " + T.title(commodity) + ".";
    if (ud) msg += " Took " + T.days(dd, ud) + " day(s).";
    if (pv.data && pv.data.length && pv.data[0].ownership !== own) msg += " Note: " + truck + " was earlier recorded as " + pv.data[0].ownership + ".";
    setFlash(msg);
    return route();
  };

  forms.tripsearch = function (f) {
    const t = String(new FormData(f).get("truck") || "").trim();
    location.hash = "#/trips" + (t ? "?truck=" + encodeURIComponent(t) : "");
    if (!t) route();
  };

  forms.reportfilter = function (f) {
    const d = new FormData(f), p = new URLSearchParams();
    if (d.get("from")) p.set("from", d.get("from"));
    if (d.get("to")) p.set("to", d.get("to"));
    const s = p.toString();
    const target = "#/report" + (s ? "?" + s : "");
    if (location.hash === target) route(); else location.hash = target;
  };

  forms.addcentre = async function (f) {
    const d = new FormData(f);
    const name = String(d.get("name")).trim(), district = String(d.get("district")).trim();
    const kind = T.KINDS.indexOf(d.get("kind")) >= 0 ? d.get("kind") : "spoke";
    if (!name || !district) return fail("Enter the centre name and district.");
    const r = await sb.from("centres").insert({ name: name, district: district, kind: kind });
    if (r.error) {
      return fail(r.error.code === "23505" ? "A centre named '" + name + "' already exists." : T.friendlyError(r.error));
    }
    setFlash("Added " + kind + " " + name + " (" + district + ").");
    return route();
  };

  // ---------- button clicks ----------

  const acts = {};

  acts.unload = async function (b, tr) {
    const id = parseInt(tr.dataset.id, 10);
    const u = tr.querySelector("[name=unload_date]").value;
    if (!T.isDate(u)) return fail("Enter a valid unload date.");
    if (u < tr.dataset.dispatch) return fail("Unload date cannot be before the dispatch date (" + tr.dataset.dispatch + ").");
    const km = T.parseNum(tr.querySelector("[name=km]").value), diesel = T.parseNum(tr.querySelector("[name=diesel]").value);
    if (Number.isNaN(km) || Number.isNaN(diesel)) return fail("Km and diesel must be numbers (0 or more).");
    const upd = { unload_date: u };
    if (km != null) upd.km = km;
    if (diesel != null) upd.diesel = diesel;
    const r = await sb.from("trips").update(upd).eq("id", id).is("unload_date", null).select();
    if (r.error) return fail(T.friendlyError(r.error));
    if (!r.data.length) return fail("Trip #" + id + " was already marked unloaded.");
    setFlash("Trip #" + id + " (" + tr.dataset.truck + ") unloaded after " + T.days(tr.dataset.dispatch, u) + " day(s).");
    return route();
  };

  acts.savetrip = async function (b, tr) {
    const id = parseInt(tr.dataset.id, 10);
    const km = T.parseNum(tr.querySelector("[name=km]").value), diesel = T.parseNum(tr.querySelector("[name=diesel]").value);
    if (Number.isNaN(km) || Number.isNaN(diesel)) return fail("Km and diesel must be numbers (0 or more).");
    const bags = T.parseBags(tr.querySelector("[name=bags]").value);
    if (Number.isNaN(bags)) return fail("Bags must be a whole number (0 or more).");
    const commodity = tr.querySelector("[name=commodity]").value || null;
    const r = await sb.from("trips").update({ km: km, diesel: diesel, bags: bags, commodity: commodity }).eq("id", id).select();
    if (r.error) return fail(T.friendlyError(r.error));
    if (!r.data.length) return fail("Could not update trip #" + id + ".");
    setFlash("Trip #" + id + " updated.");
    return route();
  };

  acts.deltrip = async function (b, tr) {
    const id = parseInt(tr.dataset.id, 10);
    const r = await sb.from("trips").delete().eq("id", id).select();
    if (r.error) return fail(T.friendlyError(r.error));
    if (!r.data.length) return fail("Could not delete trip #" + id + " (admins only).");
    setFlash("Trip deleted.");
    return route();
  };

  acts.delcentre = async function (b) {
    const r = await sb.from("centres").delete().eq("id", parseInt(b.dataset.id, 10)).select();
    if (r.error) return fail(T.friendlyError(r.error));
    if (!r.data.length) return fail("Could not delete this centre (admins only).");
    setFlash("Centre deleted.");
    return route();
  };

  acts.saverole = async function (b, tr) {
    const role = tr.querySelector("[name=role]").value;
    const r = await sb.from("profiles").update({ role: role }).eq("id", tr.dataset.id).select();
    if (r.error) return fail(T.friendlyError(r.error));
    if (!r.data.length) return fail("Could not change that role.");
    setFlash("Role updated to " + role + ".");
    return route();
  };

  acts.exportxlsx = function () { exportXlsx(); };

  acts.toggleauth = function () { authMode = authMode === "login" ? "signup" : "login"; authScreen(); };

  acts.recheck = function () { return boot(); };

  acts.signout = async function () {
    await sb.auth.signOut();
    session = null; profile = null; authMode = "login";
    authScreen();
  };

  // ---------- wiring ----------

  root.addEventListener("submit", async function (e) {
    const f = e.target.closest("form[data-form]");
    if (!f) return;
    e.preventDefault();
    const fn = forms[f.dataset.form];
    const btn = f.querySelector("button:not([type=button])");
    if (btn) btn.disabled = true;
    try {
      await fn(f);
    } catch (err) {
      console.error(err);
      if (f.dataset.form === "auth") authScreen(T.friendlyError(err), true);
      else fail("Something went wrong: " + T.friendlyError(err));
    } finally {
      if (btn && document.body.contains(btn)) btn.disabled = false;
    }
  });

  root.addEventListener("click", async function (e) {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    e.preventDefault();
    if (b.dataset.confirm && !window.confirm(b.dataset.confirm)) return;
    const fn = acts[b.dataset.act];
    if (!fn) return;
    b.disabled = true;
    try {
      await fn(b, b.closest("tr"));
    } catch (err) {
      console.error(err);
      fail("Something went wrong: " + T.friendlyError(err));
    } finally {
      if (document.body.contains(b)) b.disabled = false;
    }
  });

  window.addEventListener("hashchange", route);

  function start() {
    if (!cfg.SUPABASE_URL || /YOUR-/.test(cfg.SUPABASE_URL) || !cfg.SUPABASE_ANON_KEY || /YOUR-/.test(cfg.SUPABASE_ANON_KEY)) {
      return setupMessage();
    }
    if (!window.supabase || !window.supabase.createClient) {
      root.innerHTML = "<div class='auth'><section><div class='err'>Could not load the Supabase library. Check your internet connection and reload.</div></section></div>";
      return;
    }
    // Clean up the two values so a trailing slash, an extra path like /rest/v1, or stray spaces cannot break sign-in.
    let apiUrl;
    try { apiUrl = new URL(String(cfg.SUPABASE_URL).trim()).origin; }
    catch (e) { return setupMessage(); }
    const apiKey = String(cfg.SUPABASE_ANON_KEY).replace(/\s+/g, "");
    sb = window.supabase.createClient(apiUrl, apiKey);
    sb.auth.onAuthStateChange(function (event) {
      if (event === "SIGNED_OUT" && profile) setTimeout(function () { profile = null; session = null; authScreen(); }, 0);
    });
    boot().catch(function (e) {
      console.error(e);
      fatalScreen("Could not start: " + T.friendlyError(e));
    });
  }

  start();
})();
