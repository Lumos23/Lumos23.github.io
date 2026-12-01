// Live poll for "An Alignment Conversation".
// The presenter's browser is the host and keeps all state; phones connect to it
// peer-to-peer (PeerJS). Add &local=1 to test in one browser with no network.
(() => {
  "use strict";
  const QS = window.QUESTIONS;
  const params = new URLSearchParams(location.search);
  const IS_HOST = params.has("host");
  const LOCAL = params.get("local") === "1";
  const MEMORY = window.POLL_DEMO === true;
  const ask = (m) => (MEMORY ? true : window.confirm(m));
  const BUS = { host: null, clients: {} };
  const PREFIX = "lumos23-dec1-";
  const app = document.getElementById("app");
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const rid = (n, abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789") =>
    Array.from(crypto.getRandomValues(new Uint32Array(n)), (x) => abc[x % abc.length]).join("");
  const store = {
    get(k) {
      try {
        return JSON.parse(localStorage.getItem(k));
      } catch (e) {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
      } catch (e) {}
    },
    del(k) {
      try {
        localStorage.removeItem(k);
      } catch (e) {}
    },
  };

  // ---------------- transport ----------------
  // host: onMessage(fromId, msg); send(toId, msg)
  // client: onMessage(msg); send(msg)
  function hostTransport(code, onMessage, onStatus) {
    if (MEMORY) {
      BUS.host = onMessage;
      setTimeout(() => onStatus("ready"));
      return { send: (to, msg) => setTimeout(() => BUS.clients[to] && BUS.clients[to](JSON.parse(JSON.stringify(msg))), 30), peers: () => null };
    }
    if (LOCAL) {
      const ch = new BroadcastChannel("dec1-" + code);
      ch.onmessage = (e) => {
        if (e.data.to === "host") onMessage(e.data.from, e.data.msg);
      };
      setTimeout(() => onStatus("ready"));
      return { send: (to, msg) => ch.postMessage({ to, msg }), peers: () => null };
    }
    const conns = new Map(); // peerId -> conn
    let peer;
    const start = () => {
      peer = new Peer(PREFIX + code, { debug: 1 });
      peer.on("open", () => onStatus("ready"));
      peer.on("connection", (conn) => {
        conn.on("open", () => {
          conns.set(conn.peer, conn);
        });
        conn.on("data", (msg) => onMessage(conn.peer, msg));
        conn.on("close", () => conns.delete(conn.peer));
        conn.on("error", () => conns.delete(conn.peer));
      });
      peer.on("disconnected", () => {
        onStatus("reconnecting");
        setTimeout(() => {
          try {
            peer.reconnect();
          } catch (e) {}
        }, 1000);
      });
      peer.on("error", (err) => {
        if (err.type === "unavailable-id") {
          onStatus("waiting for the old session to close…");
          peer.destroy();
          setTimeout(start, 4000);
        } else if (err.type === "network" || err.type === "server-error" || err.type === "socket-error") {
          onStatus("network problem, retrying…");
        } else console.warn(err);
      });
    };
    start();
    return {
      send: (to, msg) => {
        const c = conns.get(to);
        if (c && c.open) c.send(msg);
      },
      peers: () => [...conns.keys()],
    };
  }
  function clientTransport(code, myId, onMessage, onStatus) {
    if (MEMORY) {
      BUS.clients[myId] = onMessage;
      setTimeout(() => onStatus("connected"), 60);
      return { send: (msg) => setTimeout(() => BUS.host && BUS.host(myId, JSON.parse(JSON.stringify(msg))), 30) };
    }
    if (LOCAL) {
      const ch = new BroadcastChannel("dec1-" + code);
      ch.onmessage = (e) => {
        if (e.data.to === myId || e.data.to === "*") onMessage(e.data.msg);
      };
      setTimeout(() => onStatus("connected"));
      return { send: (msg) => ch.postMessage({ to: "host", from: myId, msg }) };
    }
    let peer, conn, timer;
    const connect = () => {
      if (!peer || peer.destroyed) return;
      conn = peer.connect(PREFIX + code, { reliable: true });
      conn.on("open", () => {
        onStatus("connected");
      });
      conn.on("data", onMessage);
      const retry = () => {
        onStatus("reconnecting");
        clearTimeout(timer);
        timer = setTimeout(connect, 2000);
      };
      conn.on("close", retry);
      conn.on("error", retry);
    };
    const start = () => {
      peer = new Peer({ debug: 1 });
      peer.on("open", connect);
      peer.on("disconnected", () => {
        try {
          peer.reconnect();
        } catch (e) {}
      });
      peer.on("error", (err) => {
        if (err.type === "peer-unavailable") {
          onStatus("waiting for the host…");
          clearTimeout(timer);
          timer = setTimeout(connect, 3000);
        } else if (err.type === "network" || err.type === "server-error" || err.type === "socket-error") {
          onStatus("network problem, retrying…");
          clearTimeout(timer);
          timer = setTimeout(() => {
            peer.destroy();
            start();
          }, 3000);
        }
      });
    };
    start();
    return {
      send: (msg) => {
        if (conn && conn.open) conn.send(msg);
      },
    };
  }

  // ---------------- aggregation (host side) ----------------
  function aggregate(q, answers) {
    const vals = Object.values(answers || {});
    const n = vals.length;
    if (q.type === "slider") {
      const xs = vals
        .map(Number)
        .filter((x) => !isNaN(x))
        .sort((a, b) => a - b);
      const bins = new Array(10).fill(0);
      xs.forEach((x) => {
        bins[Math.min(9, Math.floor((x - q.min) / ((q.max - q.min) / 10)))]++;
      });
      const med = xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null;
      const mean = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
      return { n: xs.length, bins, med, mean };
    }
    if (q.type === "choice") {
      const counts = q.options.map(() => 0);
      const other = [];
      vals.forEach((v) => {
        if (v && typeof v.choice === "number") counts[v.choice]++;
        else if (v && v.other) other.push(String(v.other).slice(0, 140));
      });
      return { n, counts, other: shuffle(other) };
    }
    if (q.type === "realfake") {
      const items = {};
      q.items.forEach((it) => {
        items[it.key] = { real: 0, fake: 0 };
      });
      vals.forEach((v) =>
        Object.entries(v || {}).forEach(([k, x]) => {
          if (items[k] && (x === "real" || x === "fake")) items[k][x]++;
        })
      );
      const score = vals.map((v) => q.items.filter((it) => (v || {})[it.key] === (it.real ? "real" : "fake")).length);
      return { n, items, score };
    }
    if (q.type === "rank") {
      const pts = q.options.map(() => 0),
        top = q.options.map(() => 0),
        first = q.options.map(() => 0);
      const other = [];
      vals.forEach((v) => {
        ((v && v.order) || []).forEach((i, r) => {
          if (q.options[i] !== undefined) {
            pts[i] += q.pick - r;
            top[i]++;
            if (r === 0) first[i]++;
          }
        });
        if (v && v.other) other.push(String(v.other).slice(0, 140));
      });
      return { n, pts, top, first, other: shuffle(other) };
    }
    return { n };
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------------- result rendering (both sides) ----------------
  function hbar(label, count, total, opts = {}) {
    const pct = total ? Math.round((100 * count) / total) : 0;
    return `<div class="hb ${
      opts.cls || ""
    }"><div class="hb-l">${label}</div><div class="hb-t"><div class="hb-f" style="width:${pct}%"></div></div><div class="hb-v">${pct}% <span class="muted">(${count})</span></div></div>`;
  }
  function histo(q, agg, cls = "") {
    const mx = Math.max(1, ...agg.bins);
    const w = (q.max - q.min) / 10;
    return `<div class="histo ${cls}">${agg.bins
      .map(
        (c, i) =>
          `<div class="hc"><div class="hcol"><div class="hfill" style="height:${(100 * c) / mx}%"></div><span class="hn">${
            c || ""
          }</span></div><div class="hx">${q.min + i * w}–${q.min + (i + 1) * w}</div></div>`
      )
      .join("")}</div>`;
  }
  function fmt(x) {
    return x == null ? "–" : (Math.round(x * 10) / 10).toString();
  }
  function renderResults(q, agg, extra) {
    if (!agg) return "";
    const unit = q.unit || "";
    if (q.type === "slider") {
      let h = "";
      if (extra && extra.compare) {
        const [la, lb] = q.compareLabels || ["Before", "After"];
        h += `<div class="stats"><div><b>${la}</b> median ${fmt(extra.compare.med)}${unit} · n=${
          extra.compare.n
        }</div><div class="hl"><b>${lb}</b> median ${fmt(agg.med)}${unit} · n=${agg.n}</div></div>`;
        h += `<div class="pair"><div><div class="cap">${la}</div>${histo(q, extra.compare, "gray")}</div><div><div class="cap">${lb}</div>${histo(
          q,
          agg
        )}</div></div>`;
        return h;
      }
      return `<div class="stats"><div>Median <b>${fmt(agg.med)}${unit}</b></div><div>Mean <b>${fmt(agg.mean)}${unit}</b></div><div>n = <b>${
        agg.n
      }</b></div></div>${histo(q, agg)}`;
    }
    if (q.type === "choice") {
      const showAns = extra && extra.showAnswer && q.answer != null;
      let h = `<div class="bars">${q.options
        .map((o, i) =>
          hbar(esc(o) + (showAns && i === q.answer ? ' <span class="tag ok">Answer</span>' : ""), agg.counts[i], agg.n, {
            cls: showAns && i === q.answer ? "win" : "",
          })
        )
        .join("")}</div>`;
      if (q.writeIn)
        h += `<div class="cap">Write-ins (${agg.other.length})</div><div class="chips">${
          agg.other.map((t) => `<span class="chip">${esc(t)}</span>`).join("") || '<span class="muted">none yet</span>'
        }</div>`;
      if (showAns && q.answerNote) h += `<p class="note">${esc(q.answerNote)}</p>`;
      return h;
    }
    if (q.type === "realfake") {
      const showAns = extra && extra.showAnswer;
      let h = `<div class="bars">${q.items
        .map((it) => {
          const r = agg.items[it.key];
          const tot = r.real + r.fake;
          const lab = `<b>${it.key}</b> ` + (showAns ? `<span class="tag ${it.real ? "real" : "fake"}">${it.real ? "Real" : "Made up"}</span>` : "");
          return hbar(lab, r.real, tot, { cls: showAns ? (it.real ? "win" : "") : "" });
        })
        .join("")}</div><p class="note">Bars show the share of the room voting <b>Real</b>.</p>`;
      if (showAns && agg.score.length) {
        const counts = new Array(q.items.length + 1).fill(0);
        agg.score.forEach((s) => counts[s]++);
        h += `<div class="cap">How many each person got right</div><div class="scorebar">${counts
          .map(
            (c, i) =>
              `<div><div class="sb" style="height:${agg.n ? (100 * c) / agg.n : 0}%"></div><span>${i}/${
                q.items.length
              }</span><span class="muted">${c}</span></div>`
          )
          .join("")}</div>`;
        if (q.source) h += `<p class="note">${esc(q.source)}</p>`;
      }
      return h;
    }
    if (q.type === "rank") {
      const order = q.options.map((_, i) => i).sort((a, b) => agg.pts[b] - agg.pts[a]);
      const mx = Math.max(1, ...agg.pts);
      let h = `<div class="bars">${order
        .map(
          (i, r) =>
            `<div class="hb ${r === 0 && agg.pts[i] ? "win" : ""}"><div class="hb-l">${r + 1}. ${esc(
              q.options[i]
            )}</div><div class="hb-t"><div class="hb-f" style="width:${(100 * agg.pts[i]) / mx}%"></div></div><div class="hb-v">${
              agg.pts[i]
            } pts <span class="muted">· top-3 for ${agg.top[i]}</span></div></div>`
        )
        .join("")}</div><p class="note">Points: 1st = ${q.pick}, 2nd = ${q.pick - 1}, 3rd = ${q.pick - 2}. n = ${agg.n}</p>`;
      if (q.writeIn)
        h += `<div class="cap">Write-ins (${agg.other.length})</div><div class="chips">${
          agg.other.map((t) => `<span class="chip">${esc(t)}</span>`).join("") || '<span class="muted">none yet</span>'
        }</div>`;
      return h;
    }
    return "";
  }

  // ---------------- HOST ----------------
  function runHost(root, opts) {
    root = root || app;
    opts = opts || {};
    const $ = (sel) => root.querySelector(sel);
    const HKEY = opts.storeKey || "dec1-host";
    let S = store.get(HKEY);
    if (!S || !S.code) S = { code: rid(4), started: false, cur: 0, revealed: {}, showAnswer: {}, players: {}, answers: {} };
    if (!(S.cur >= 0 && S.cur < QS.length)) S.cur = 0;
    const save = () => store.set(HKEY, S);
    save();
    const peerOf = {}; // uid -> transport id
    let status = "starting…";
    const t = hostTransport(S.code, onMsg, (s) => {
      status = s;
      renderStatus();
      if (s === "ready") broadcast();
    });
    const joinUrl = () =>
      opts.joinBase
        ? `${opts.joinBase}?room=${S.code}`
        : `${location.origin}${location.pathname.replace(/index\.html$/, "")}?room=${S.code}${LOCAL ? "&local=1" : ""}`;

    function onMsg(from, m) {
      if (!m || typeof m !== "object") return;
      const uid = String(m.uid || "").slice(0, 40);
      if (!uid) return;
      if (m.t === "join") {
        const name =
          String(m.name || "")
            .trim()
            .slice(0, 40) || "Anonymous";
        S.players[uid] = { name, at: Date.now() };
        peerOf[uid] = from;
        save();
        render();
        broadcast();
      } else if (m.t === "answer") {
        peerOf[uid] = from;
        const q = QS.find((x) => x.id === m.qid);
        if (!q || !S.players[uid]) return;
        if (QS[S.cur].id !== q.id || !S.started) return; // only the open question
        if (!S.answers[q.id]) S.answers[q.id] = {};
        S.answers[q.id][uid] = clean(q, m.value);
        save();
        render();
        broadcast();
      } else if (m.t === "hello") {
        peerOf[uid] = from;
        sendTo(uid);
      }
    }
    function clean(q, v) {
      if (q.type === "slider") return Math.max(q.min, Math.min(q.max, Math.round(Number(v) || 0)));
      if (q.type === "choice")
        return v && typeof v.choice === "number"
          ? { choice: Math.max(0, Math.min(q.options.length - 1, v.choice | 0)) }
          : { other: String((v && v.other) || "").slice(0, 140) };
      if (q.type === "realfake") {
        const o = {};
        q.items.forEach((it) => {
          if (v && (v[it.key] === "real" || v[it.key] === "fake")) o[it.key] = v[it.key];
        });
        return o;
      }
      if (q.type === "rank")
        return {
          order: (Array.isArray(v && v.order) ? v.order : [])
            .map((x) => x | 0)
            .filter((x, i, a) => x >= 0 && x < q.options.length && a.indexOf(x) === i)
            .slice(0, q.pick),
          other: String((v && v.other) || "").slice(0, 140),
        };
      return null;
    }
    function publicState(uid) {
      const q = QS[S.cur];
      const ans = S.answers[q.id] || {};
      const rev = !!S.revealed[q.id];
      const extra = { showAnswer: !!S.showAnswer[q.id] };
      if (rev && q.compareWith)
        extra.compare = aggregate(
          QS.find((x) => x.id === q.compareWith),
          S.answers[q.compareWith]
        );
      return {
        t: "state",
        started: S.started,
        cur: S.cur,
        nPlayers: Object.keys(S.players).length,
        nAnswered: Object.keys(ans).length,
        revealed: rev,
        agg: rev ? aggregate(q, ans) : null,
        extra,
        mine: uid && ans[uid] !== undefined ? ans[uid] : null,
        known: !!(uid && S.players[uid]),
      };
    }
    function sendTo(uid) {
      if (LOCAL) t.send(uid, publicState(uid));
      else if (peerOf[uid]) t.send(peerOf[uid], publicState(uid));
    }
    function broadcast() {
      Object.keys(S.players).forEach(sendTo);
    }

    function renderStatus() {
      const el = $("#status");
      if (el) el.textContent = status === "ready" ? (LOCAL ? "local test mode" : "live") : status;
    }
    function render() {
      if (!S.started) return renderLobby();
      const q = QS[S.cur];
      const ans = S.answers[q.id] || {};
      const nP = Object.keys(S.players).length,
        nA = Object.keys(ans).length;
      const rev = !!S.revealed[q.id];
      const hasAnswer = q.type === "realfake" || q.answer != null;
      const extra = { showAnswer: !!S.showAnswer[q.id] };
      if (q.compareWith)
        extra.compare = aggregate(
          QS.find((x) => x.id === q.compareWith),
          S.answers[q.compareWith]
        );
      root.innerHTML = `
      <header class="hbar"><div class="brand">An Alignment Conversation</div>
        <div class="hmeta">Room <b>${S.code}</b> · ${nP} joined · <span id="status"></span></div></header>
      <div class="host-q">
        <div class="part">${esc(q.part || "")} · Question ${S.cur + 1} of ${QS.length}</div>
        <h1>${esc(q.title)}</h1>
        <p class="prompt">${esc(q.prompt || "")}</p>
        ${q.type === "realfake" ? `<ol class="items">${q.items.map((it) => `<li><b>${it.key}.</b> ${esc(it.text)}</li>`).join("")}</ol>` : ""}
        <div class="answered"><div class="ab"><div class="af" style="width:${
          nP ? (100 * nA) / nP : 0
        }%"></div></div><span><b>${nA}</b> of ${nP} answered</span></div>
        ${
          rev
            ? `<section class="results">${renderResults(q, aggregate(q, ans), extra)}</section>`
            : `<p class="muted big-hint">Results are hidden until you show them.</p>`
        }
      </div>
      <footer class="controls">
        <button id="prev" ${S.cur === 0 ? "disabled" : ""}>← Prev</button>
        <button id="rev" class="primary">${rev ? "Hide results" : "Show results"}</button>
        ${hasAnswer ? `<button id="ans" ${rev ? "" : "disabled"}>${S.showAnswer[q.id] ? "Hide answer" : "Reveal answer"}</button>` : ""}
        <button id="next" ${S.cur === QS.length - 1 ? "disabled" : ""}>Next →</button>
        <select id="jump">${QS.map(
          (x, i) => `<option value="${i}" ${i === S.cur ? "selected" : ""}>${i + 1}. ${esc(x.title.slice(0, 60))}</option>`
        ).join("")}</select>
        <span class="spacer"></span>
        <button id="lobby" class="ghost">Lobby</button>
        <button id="clear" class="ghost">Clear this question</button>
        <button id="reset" class="ghost danger">New room</button>
      </footer>`;
      renderStatus();
      $("#prev").onclick = () => go(S.cur - 1);
      $("#next").onclick = () => go(S.cur + 1);
      $("#jump").onchange = (e) => go(+e.target.value);
      $("#rev").onclick = () => {
        S.revealed[q.id] = !rev;
        if (rev) S.showAnswer[q.id] = false;
        save();
        render();
        broadcast();
      };
      if ($("#ans"))
        $("#ans").onclick = () => {
          S.showAnswer[q.id] = !S.showAnswer[q.id];
          save();
          render();
          broadcast();
        };
      $("#lobby").onclick = () => {
        S.started = false;
        save();
        render();
        broadcast();
      };
      $("#clear").onclick = () => {
        if (ask("Delete all answers to this question?")) {
          delete S.answers[q.id];
          S.revealed[q.id] = false;
          S.showAnswer[q.id] = false;
          save();
          render();
          broadcast();
        }
      };
      $("#reset").onclick = resetRoom;
    }
    function go(i) {
      if (i < 0 || i >= QS.length) return;
      S.cur = i;
      save();
      render();
      broadcast();
    }
    function resetRoom() {
      if (!ask("Start a new room? Everyone has to join again, and all answers are deleted.")) return;
      store.del(HKEY);
      if (opts.onReset) opts.onReset();
      else location.reload();
    }
    function renderLobby() {
      const names = Object.values(S.players)
        .sort((a, b) => a.at - b.at)
        .map((p) => p.name);
      root.innerHTML = `
      <header class="hbar"><div class="brand">An Alignment Conversation</div>
        <div class="hmeta">Room <b>${S.code}</b> · <span id="status"></span></div></header>
      <div class="lobby">
        <div class="join">
          <h1>Join on your phone</h1>
          <div id="qr" class="qr"></div>
          <p class="url">${esc(joinUrl().replace(/^https?:\/\//, ""))}</p>
          <p class="muted">Room code <b class="code">${S.code}</b></p>
        </div>
        <div class="who">
          <h2>${names.length} joined</h2>
          <div class="names">${
            names.map((n) => `<span class="name">${esc(n)}</span>`).join("") || '<span class="muted">Waiting for people…</span>'
          }</div>
          <p class="muted">Names are only shown here. Results are anonymous.</p>
          <div class="lobby-actions"><button id="start" class="primary big">${Object.keys(S.answers).length ? "Resume" : "Start"}</button>
          <button id="reset" class="ghost danger">New room</button></div>
        </div>
      </div>`;
      renderStatus();
      if (window.QRCode) new QRCode($("#qr"), { text: joinUrl(), width: 280, height: 280, colorDark: "#1B1B1B", colorLight: "#FBFAF7" });
      $("#start").onclick = () => {
        S.started = true;
        save();
        render();
        broadcast();
      };
      $("#reset").onclick = resetRoom;
    }
    document.addEventListener("keydown", (e) => {
      if (!S.started || e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
      if (e.key === "ArrowRight") go(S.cur + 1);
      if (e.key === "ArrowLeft") go(S.cur - 1);
      if (e.key === " ") {
        e.preventDefault();
        const r = $("#rev");
        if (r) r.click();
      }
    });
    render();
  }

  // ---------------- PARTICIPANT ----------------
  function runClient(root, opts) {
    root = root || app;
    opts = opts || {};
    const $ = (sel) => root.querySelector(sel);
    let code = (opts.code || params.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!code) return askCode();
    const key = "dec1-me-" + code + (opts.as || params.get("as") || "");
    let me = store.get(key);
    if (!me || !me.uid) {
      me = { uid: rid(12, "abcdefghijkmnpqrstuvwxyz23456789"), name: "" };
      store.set(key, me);
    }
    let st = null,
      status = "connecting…",
      draft = {},
      editing = false,
      lastQ = null;
    const t = clientTransport(code, me.uid, onState, (s) => {
      status = s;
      if (s === "connected") {
        if (me.name) t.send({ t: "join", uid: me.uid, name: me.name });
        else t.send({ t: "hello", uid: me.uid });
      }
      render();
    });

    function onState(m) {
      if (!m || m.t !== "state") return;
      if (me.name && !m.known) t.send({ t: "join", uid: me.uid, name: me.name });
      const qChanged = !st || st.cur !== m.cur;
      st = m;
      if (qChanged) {
        editing = false;
        draft = {};
      }
      if (!qChanged && editing) {
        renderResultsOnly();
        return;
      }
      render();
    }
    function bar() {
      return `<header class="pbar"><span>An Alignment Conversation</span><span class="muted">${
        status === "connected" ? "" : esc(status)
      }</span></header>`;
    }
    function render() {
      if (!me.name) {
        root.innerHTML = `${bar()}<div class="card center"><h1>Welcome!</h1><p>Sign in with your name. Your answers stay anonymous; only the host sees who joined.</p>
        <input id="nm" maxlength="40" placeholder="Your name" autocomplete="name"><button id="go" class="primary big">Join</button></div>`;
        const go = () => {
          const v = $("#nm").value.trim();
          if (!v) return;
          me.name = v;
          store.set(key, me);
          t.send({ t: "join", uid: me.uid, name: me.name });
          render();
        };
        $("#go").onclick = go;
        $("#nm").onkeydown = (e) => {
          if (e.key === "Enter") go();
        };
        $("#nm").focus();
        return;
      }
      if (!st || !st.started) {
        root.innerHTML = `${bar()}<div class="card center"><h1>Hi, ${esc(me.name)}!</h1><p>You’re in. We’ll start when everyone’s here.</p>
        <p class="muted">${st ? st.nPlayers + " joined" : "Connecting to the room…"}</p><button id="rename" class="ghost">Change name</button></div>`;
        $("#rename").onclick = () => {
          me.name = "";
          store.set(key, me);
          render();
        };
        return;
      }
      const q = QS[st.cur];
      const answered = st.mine !== null && st.mine !== undefined;
      let body;
      if (answered && !editing) {
        body = `<div class="done"><b>Answer received.</b> <button id="edit" class="ghost">Change</button></div>`;
      } else body = inputFor(q, answered ? st.mine : null);
      root.innerHTML = `${bar()}<div class="card">
      <div class="part">${esc(q.part || "")}</div><h2>${esc(q.title)}</h2><p class="prompt">${esc(q.prompt || "")}</p>
      ${body}
      <div id="res">${st.revealed ? `<div class="results small">${renderResults(q, st.agg, st.extra)}</div>` : ""}</div>
      <p class="muted foot" id="cnt">${st.nAnswered} of ${st.nPlayers} answered</p></div>`;
      if ($("#edit"))
        $("#edit").onclick = () => {
          editing = true;
          render();
        };
      wire(q, answered ? st.mine : null);
    }
    function renderResultsOnly() {
      const el = $("#res");
      if (!el || !st) return;
      const q = QS[st.cur];
      el.innerHTML = st.revealed ? `<div class="results small">${renderResults(q, st.agg, st.extra)}</div>` : "";
      const f = $("#cnt");
      if (f) f.textContent = `${st.nAnswered} of ${st.nPlayers} answered`;
    }
    function submit(q, value) {
      t.send({ t: "answer", uid: me.uid, qid: q.id, value });
      editing = false;
      st.mine = value;
      render();
    }
    function inputFor(q, prev) {
      if (q.type === "slider") {
        const v = prev != null ? prev : q.start;
        return `<div class="slider"><div class="sval"><span id="sv">${v}</span>${q.unit || ""}</div>
        <input id="sl" type="range" min="${q.min}" max="${q.max}" step="1" value="${v}">
        <div class="ends"><span>${q.min}</span><span>${q.max}</span></div></div><button id="sub" class="primary big">Submit</button>`;
      }
      if (q.type === "choice") {
        return `<div class="opts">${q.options
          .map((o, i) => `<button class="opt ${prev && prev.choice === i ? "sel" : ""}" data-i="${i}">${esc(o)}</button>`)
          .join("")}</div>
        ${
          q.writeIn
            ? `<div class="wi"><input id="oth" maxlength="140" placeholder="Or write your own…" value="${
                prev && prev.other ? esc(prev.other) : ""
              }"><button id="subo" class="primary">Send</button></div>`
            : ""
        }`;
      }
      if (q.type === "realfake") {
        const p = prev || {};
        return `<div class="rf">${q.items
          .map(
            (it) => `<div class="rfi"><p><b>${it.key}.</b> ${esc(it.text)}</p><div class="rfb">
        <button class="tog ${p[it.key] === "real" ? "sel" : ""}" data-k="${it.key}" data-v="real">Real</button>
        <button class="tog ${p[it.key] === "fake" ? "sel" : ""}" data-k="${it.key}" data-v="fake">Made up</button></div></div>`
          )
          .join("")}</div>
        <button id="sub" class="primary big">Submit</button>`;
      }
      if (q.type === "rank") {
        return `<div class="slots" id="slots"></div><div class="opts" id="ropts">${q.options
          .map((o, i) => `<button class="opt" data-i="${i}">${esc(o)}</button>`)
          .join("")}</div>
        ${
          q.writeIn
            ? `<input id="oth" maxlength="140" placeholder="Something else? (optional)" value="${prev && prev.other ? esc(prev.other) : ""}">`
            : ""
        }
        <button id="sub" class="primary big">Submit</button>`;
      }
      return "";
    }
    function wire(q, prev) {
      if (!$("#sub") && !$(".opt") && !$("#subo")) return;
      if (q.type === "slider") {
        $("#sl").oninput = (e) => {
          $("#sv").textContent = e.target.value;
          editing = true;
        };
        $("#sub").onclick = () => submit(q, +$("#sl").value);
      }
      if (q.type === "choice") {
        root.querySelectorAll(".opt").forEach((b) => (b.onclick = () => submit(q, { choice: +b.dataset.i })));
        if ($("#oth")) {
          $("#oth").oninput = () => {
            editing = true;
          };
          $("#subo").onclick = () => {
            const v = $("#oth").value.trim();
            if (v) submit(q, { other: v });
          };
        }
      }
      if (q.type === "realfake") {
        draft = Object.assign({}, prev || {}, draft);
        root.querySelectorAll(".tog").forEach(
          (b) =>
            (b.onclick = () => {
              draft[b.dataset.k] = b.dataset.v;
              editing = true;
              root.querySelectorAll(`.tog[data-k="${b.dataset.k}"]`).forEach((x) => x.classList.toggle("sel", x === b));
            })
        );
        $("#sub").onclick = () => {
          const missing = q.items.filter((it) => !draft[it.key]).map((it) => it.key);
          if (missing.length && !ask(`You skipped ${missing.join(", ")}. Submit anyway?`)) return;
          submit(q, Object.assign({}, draft));
        };
      }
      if (q.type === "rank") {
        let order = draft.order || (prev && prev.order ? prev.order.slice() : []);
        const paint = () => {
          draft.order = order;
          $("#slots").innerHTML = Array.from(
            { length: q.pick },
            (_, r) =>
              `<div class="slot ${order[r] != null ? "fill" : ""}"><span class="rk">${r + 1}</span>${
                order[r] != null ? esc(q.options[order[r]]) : '<span class="muted">tap an option</span>'
              }</div>`
          ).join("");
          root.querySelectorAll("#ropts .opt").forEach((b) => {
            const r = order.indexOf(+b.dataset.i);
            b.classList.toggle("sel", r >= 0);
            b.dataset.rank = r >= 0 ? r + 1 : "";
          });
        };
        root.querySelectorAll("#ropts .opt").forEach(
          (b) =>
            (b.onclick = () => {
              const i = +b.dataset.i,
                r = order.indexOf(i);
              editing = true;
              if (r >= 0) order.splice(r, 1);
              else if (order.length < q.pick) order.push(i);
              paint();
            })
        );
        if ($("#oth"))
          $("#oth").oninput = () => {
            editing = true;
          };
        paint();
        $("#sub").onclick = () => {
          if (!order.length) return;
          submit(q, { order: order.slice(), other: $("#oth") ? $("#oth").value.trim() : "" });
        };
      }
    }
    render();
  }
  function askCode() {
    app.innerHTML = `<header class="pbar"><span>An Alignment Conversation</span></header><div class="card center"><h1>Join the poll</h1>
    <input id="cd" maxlength="6" placeholder="Room code" autocapitalize="characters"><button id="go" class="primary big">Go</button>
    <p class="muted"><a href="?host">I’m the presenter</a></p></div>`;
    const go = () => {
      const c = $("#cd").value.trim().toUpperCase();
      if (c) location.search = "?room=" + encodeURIComponent(c) + (LOCAL ? "&local=1" : "");
    };
    $("#go").onclick = go;
    $("#cd").onkeydown = (e) => {
      if (e.key === "Enter") go();
    };
  }

  window.PollApp = { runHost, runClient };
  if (window.POLL_DEMO) return;
  if (!LOCAL && !window.Peer) {
    app.innerHTML = '<p class="center pad">Could not load the connection library. Check your internet connection and reload.</p>';
    return;
  }
  if (IS_HOST) runHost();
  else runClient();
})();
