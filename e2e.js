// Encryption on this page (end-to-end). The same formats as the flip phone and the tablets (E2eCrypto.java), with the browser's own
// WebCrypto: AES-256-GCM for words and files, ECDH P-256 + HMAC-SHA256 to get the keys from the flip phone with a Pairing Code.
// The flip phone turns it on and makes the keys. Until encryption is used for this room, nothing here changes anything.
(function (G) {
  "use strict";
  const TOKEN = "FRENC1:";
  const enc = new TextEncoder(), dec = new TextDecoder();
  const subtle = G.crypto.subtle;
  const LOCKED_PREFIX = "🔒 Locked message";
  const LOCKED_NOTE = LOCKED_PREFIX + ". It opens by itself once this page has the key from the flip phone.";

  // ---------- base64url (no padding), hex
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  function b64u(d) {
    let s = "", i = 0;
    for (; i + 2 < d.length; i += 3) {
      const v = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      s += B64[v >>> 18] + B64[(v >>> 12) & 63] + B64[(v >>> 6) & 63] + B64[v & 63];
    }
    const rest = d.length - i;
    if (rest === 1) { const v = d[i] << 16; s += B64[v >>> 18] + B64[(v >>> 12) & 63]; }
    else if (rest === 2) { const v = (d[i] << 16) | (d[i + 1] << 8); s += B64[v >>> 18] + B64[(v >>> 12) & 63] + B64[(v >>> 6) & 63]; }
    return s;
  }
  function unb64u(s) {
    if (typeof s !== "string") return null;
    let len = s.length;
    while (len > 0 && s.charCodeAt(len - 1) === 61) len--;
    if (len % 4 === 1) return null;
    const out = new Uint8Array(Math.floor(len * 3 / 4));
    let acc = 0, bits = 0, o = 0;
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      let v;
      if (c >= 65 && c <= 90) v = c - 65;
      else if (c >= 97 && c <= 122) v = c - 71;
      else if (c >= 48 && c <= 57) v = c + 4;
      else if (c === 45 || c === 43) v = 62;
      else if (c === 95 || c === 47) v = 63;
      else return null;
      acc = ((acc << 6) | v) & 0xFFFFFF;
      bits += 6;
      if (bits >= 8) { bits -= 8; out[o++] = (acc >>> bits) & 0xFF; }
    }
    return o === out.length ? out : out.slice(0, o);
  }
  function hex(d) { let s = ""; for (const b of d) s += (b < 16 ? "0" : "") + b.toString(16); return s; }

  // ---------- the keys of the room: "R1;" + on + ";" + current id + ";" + time + ";" + id=key,id=key...
  function validKeyId(id) { return typeof id === "string" && /^[0-9a-z]{1,16}$/.test(id); }
  function parseRing(s) {
    try {
      if (typeof s !== "string" || !s.startsWith("R1;")) return null;
      const p = s.split(";");
      if (p.length !== 5 || !/^-?\d+$/.test(p[3])) return null;
      const keys = new Map();
      if (p[4] !== "") {
        for (const kv of p[4].split(",")) {
          const eq = kv.indexOf("=");
          if (eq <= 0) return null;
          const id = kv.slice(0, eq), key = unb64u(kv.slice(eq + 1));
          if (!validKeyId(id) || !key || key.length !== 32) return null;
          keys.set(id, key);
        }
      }
      if (!keys.size || !keys.has(p[2])) return null;
      return { on: p[1] === "1", cur: p[2], at: Number(p[3]), keys, raw: s, aes: new Map() };
    } catch (e) {
      return null;
    }
  }
  function sealing(r) { return !!(r && r.on && r.keys.has(r.cur)); }

  async function aesKey(r, id) {
    if (!r) return null;
    let k = r.aes.get(id);
    if (!k) {
      const raw = r.keys.get(id);
      if (!raw) return null;
      k = await subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
      r.aes.set(id, k);
    }
    return k;
  }
  async function gcmSeal(key, plain, aad) {
    const iv = G.crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, plain));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv);
    out.set(ct, 12);
    return out;
  }
  async function gcmOpen(key, sealed, aad) {
    if (!key || !sealed || sealed.length < 28) return null;
    try {
      return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData: aad, tagLength: 128 }, key, sealed.subarray(12)));
    } catch (e) {
      return null;
    }
  }

  let missingHook = null;
  function missing(id) { if (missingHook) try { missingHook(id); } catch (e) { /* only a hint */ } }

  // ---------- words
  function isToken(s) { return typeof s === "string" && s.startsWith(TOKEN); }
  async function sealText(r, plain) {
    if (!r || !r.keys.has(r.cur)) throw new Error("no key");
    const sealed = await gcmSeal(await aesKey(r, r.cur), enc.encode(plain), enc.encode(TOKEN + r.cur));
    return TOKEN + r.cur + ":" + b64u(sealed);
  }
  /** The words, or null when this device cannot open them (no such key, or damaged). */
  async function openText(r, token) {
    if (!isToken(token)) return null;
    const c = token.indexOf(":", TOKEN.length);
    if (c < 0) return null;
    const id = token.slice(TOKEN.length, c);
    if (!validKeyId(id)) return null;
    const key = await aesKey(r, id);
    if (!key) { missing(id); return null; }
    const sealed = unb64u(token.slice(c + 1));
    if (!sealed) return null;
    const plain = await gcmOpen(key, sealed, enc.encode(TOKEN + id));
    return plain ? dec.decode(plain) : null;
  }

  // ---------- files: "FRE1" + 1 byte id length + id + iv + ciphertext + tag
  function isSealedFile(d) { return !!d && d.length >= 5 && d[0] === 70 && d[1] === 82 && d[2] === 69 && d[3] === 49; }
  async function sealFile(r, plain) {
    if (!r || !r.keys.has(r.cur)) throw new Error("no key");
    const id = enc.encode(r.cur);
    const sealed = await gcmSeal(await aesKey(r, r.cur), plain, enc.encode("FRE1:" + r.cur));
    const out = new Uint8Array(5 + id.length + sealed.length);
    out.set([70, 82, 69, 49]);
    out[4] = id.length;
    out.set(id, 5);
    out.set(sealed, 5 + id.length);
    return out;
  }
  /** A file that was never locked comes back as it is; a locked one opens, or this throws (no key / damaged / cut off). */
  async function openFile(r, d) {
    if (!isSealedFile(d)) return d;
    const n = d[4];
    if (d.length < 5 + n + 28) throw new Error("locked file is cut off");
    const id = dec.decode(d.subarray(5, 5 + n));
    if (!validKeyId(id)) throw new Error("locked file is damaged");
    const key = await aesKey(r, id);
    if (!key) { missing(id); throw new Error("locked with a key this device does not have"); }
    const plain = await gcmOpen(key, d.subarray(5 + n), enc.encode("FRE1:" + id));
    if (!plain) throw new Error("locked file is damaged or cut off");
    return plain;
  }

  // ---------- JSON written to the database: which values are locked (the same rules as E2eCrypto.sealField / newWords)
  function sealField(path, field) {
    if (!path.length || !field) return false;
    const top = path[0];
    if (top === "messages" || top === "deletedMessages") return field === "body" || field === "contactName";
    if (top === "drafts") return path.length >= 2 && (path[1] === "tab" || path[1] === "phone") && field === "t";
    return false;
  }
  function newWords(path) {
    if (!path.length) return true;
    const top = path[0];
    if (top === "drafts") return true;
    if (top !== "messages") return false;
    const box = path.length > 1 ? path[1] : "";
    return box !== "incoming" && box !== "sent";
  }
  function splitKey(k) { return String(k).split("/").filter((x) => x); }
  /** Locks the right string values of a JSON text written to rooms/[room]/[base...]. Throws when a value must be locked and cannot be. */
  async function sealJsonText(r, text, base) {
    let v;
    try { v = JSON.parse(text); } catch (e) { return text; } // not JSON: the database refuses it anyway
    let changed = false;
    const one = async (s, parent) => {
      if (isToken(s) || !(r || newWords(parent))) return s; // no keys: only new words are refused, old records move as they are
      changed = true;
      return sealText(r, s);
    };
    const walk = async (o, path) => {
      if (Array.isArray(o)) {
        for (let i = 0; i < o.length; i++) if (o[i] && typeof o[i] === "object") o[i] = await walk(o[i], path);
        return o;
      }
      for (const k of Object.keys(o)) {
        const val = o[k], segs = splitKey(k);
        if (typeof val === "string") {
          const field = segs.length ? segs[segs.length - 1] : null, parent = path.concat(segs.slice(0, -1));
          if (field && sealField(parent, field)) o[k] = await one(val, parent);
        } else if (val && typeof val === "object") {
          o[k] = await walk(val, path.concat(segs));
        }
      }
      return o;
    };
    if (typeof v === "string") {
      const field = base.length ? base[base.length - 1] : null, parent = base.slice(0, -1);
      if (!field || !sealField(parent, field)) return text;
      const s = await one(v, parent);
      return changed ? JSON.stringify(s) : text;
    }
    if (!v || typeof v !== "object") return text;
    v = await walk(v, base);
    return changed ? JSON.stringify(v) : text;
  }
  /** Opens every locked value in a JSON text (what cannot be opened stays as it is). */
  async function openJsonText(r, text) {
    if (typeof text !== "string" || text.indexOf(TOKEN) < 0) return text;
    let v;
    try { v = JSON.parse(text); } catch (e) { return text; }
    if (isToken(v)) { const p = await openText(r, v); return p == null ? text : JSON.stringify(p); }
    const spots = [];
    const walk = (o) => {
      if (Array.isArray(o)) { o.forEach((x, i) => { if (isToken(x)) spots.push([o, i, x]); else if (x && typeof x === "object") walk(x); }); return; }
      for (const k of Object.keys(o)) { const x = o[k]; if (isToken(x)) spots.push([o, k, x]); else if (x && typeof x === "object") walk(x); }
    };
    if (v && typeof v === "object") walk(v);
    if (!spots.length) return text;
    const opened = await Promise.all(spots.map((s) => openText(r, s[2])));
    let any = false;
    opened.forEach((p, i) => { if (p != null) { spots[i][0][spots[i][1]] = p; any = true; } });
    return any ? JSON.stringify(v) : text;
  }

  // ---------- pairing and handing keys to devices (the same as E2eCrypto.java)
  function normCode(code) { return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  async function sha256(bytes) { return new Uint8Array(await subtle.digest("SHA-256", bytes)); }
  async function pairHash(code) { return hex(await sha256(enc.encode("fr-pair|" + normCode(code)))); }
  async function pairMacKey(code) { return sha256(enc.encode("fr-e2e-mac|" + normCode(code))); }
  function reqMessage(room, uid, pub) { return "req|" + room + "|" + uid + "|" + pub; }
  function boxMessage(room, uid, flipPub, data) { return "box|" + room + "|" + uid + "|" + flipPub + "|" + data; }
  async function hmac(keyBytes, msg) {
    const k = await subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await subtle.sign("HMAC", k, enc.encode(msg)));
  }
  async function mac(keyBytes, msg) { return b64u(await hmac(keyBytes, msg)); }
  /** What a device vouches for when it asks the flip phone to send something: who gets it, the words, the file and when (E2eCrypto.outMessage). */
  function outMessage(to, body, imageUrl, attachmentType, attachmentUrl, sendAt) {
    let s = "out1";
    for (const x of [to, body, imageUrl, attachmentType, attachmentUrl, String(Math.round(Number(sendAt) || 0))]) { const v = x == null ? "" : String(x); s += "|" + v.length + ":" + v; }
    return s;
  }
  async function outProof(r, msg) {
    const key = r && r.keys.get(r.cur);
    return key ? r.cur + ":" + await mac(await hmac(key, "fr-out1"), msg) : null;
  }
  async function macOk(keyBytes, msg, m) {
    const want = await hmac(keyBytes, msg), got = unb64u(m);
    if (!got || got.length !== want.length) return false;
    let x = 0;
    for (let i = 0; i < want.length; i++) x |= want[i] ^ got[i];
    return x === 0;
  }
  async function newKeyPair() {
    const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    return { pub: b64u(new Uint8Array(await subtle.exportKey("spki", kp.publicKey))), priv: b64u(new Uint8Array(await subtle.exportKey("pkcs8", kp.privateKey))) };
  }
  async function deviceKey(privStr, pubStr) {
    const pubBytes = unb64u(pubStr), privBytes = unb64u(privStr);
    if (!pubBytes || !privBytes) throw new Error("bad key");
    const pub = await subtle.importKey("spki", pubBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const priv = await subtle.importKey("pkcs8", privBytes, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const x = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256));
    const label = enc.encode("fr-e2e-dev|");
    const all = new Uint8Array(label.length + x.length);
    all.set(label);
    all.set(x, label.length);
    return sha256(all);
  }
  async function boxSeal(dk, room, uid, ringText) {
    const k = await subtle.importKey("raw", dk, { name: "AES-GCM" }, false, ["encrypt"]);
    return b64u(await gcmSeal(k, enc.encode(ringText), enc.encode("box|" + room + "|" + uid)));
  }
  async function boxOpen(dk, room, uid, data) {
    const sealed = unb64u(data);
    if (!sealed) return null;
    const k = await subtle.importKey("raw", dk, { name: "AES-GCM" }, false, ["decrypt"]);
    const plain = await gcmOpen(k, sealed, enc.encode("box|" + room + "|" + uid));
    return plain ? parseRing(dec.decode(plain)) : null;
  }

  const E2E = {
    TOKEN, LOCKED_NOTE, b64u, unb64u, hex, parseRing, sealing, isToken, sealText, openText, isSealedFile, sealFile, openFile,
    sealField, newWords, sealJsonText, openJsonText, normCode, pairHash, pairMacKey, reqMessage, boxMessage, mac, macOk, outMessage, outProof, newKeyPair,
    deviceKey, boxSeal, boxOpen,
  };
  G.E2E = E2E;
  if (!G.document) return; // on a computer (the test): only the building blocks

  // ================================================================== on the page
  const LS = "flip_relay_e2e";
  let cfg = null, cache = null, pairing = false, pairProblem = null, refreshing = false, lastRefresh = 0, lastRefused = 0, startedEngaged = false;
  function st() { try { return JSON.parse(G.localStorage.getItem(LS) || "{}") || {}; } catch (e) { return {}; } }
  function put(o) { try { G.localStorage.setItem(LS, JSON.stringify(o)); } catch (e) { /* storage blocked */ } cache = null; }
  G.addEventListener("storage", (e) => { if (e.key === LS) cache = null; }); // another tab of this page got the key
  function curRoom() {
    try { if (cfg) { const r = cfg.room(); if (r) return r; } } catch (e) { /* not ready */ }
    try { return G.localStorage.getItem("flip_relay_room"); } catch (e) { return null; }
  }
  function state() {
    const room = curRoom();
    if (cache && cache.room === room) return cache;
    const s = st();
    // the flip phone was reset and has a new key: the old one is not used (the flip could not open what it locks) until a new code
    const stale = !!room && s.room === room && s.askState === NEW_FLIP;
    const ring = room && s.room === room && !stale ? parseRing(s.ring) : null;
    const here = !!room && s.stateRoom === room, on = here && !!s.roomOn, ever = here && !!s.roomEver;
    cache = { room, ring, on, ever, mustLock: !ring && on };
    return cache;
  }
  E2E.ring = () => state().ring;
  /** Encryption is in use for this room (it is or was on, and this page has the key; or it is on and this page has none yet): only then does anything here change. */
  function engaged(s) { return !!(s.mustLock || (s.ring && (s.on || s.ever || s.ring.on))); }
  E2E.active = () => engaged(state());
  /** The flip has encryption on and this page has no key: nothing may be sent from here (it would go up unlocked). */
  E2E.cannotSend = () => { const s = state(); return E2E.takenOff() || (!s.ring && s.mustLock); };
  /** This page was removed (on the flip phone or the dashboard): it gets nothing until it is paired again. */
  E2E.takenOff = () => { const room = curRoom(); return !!room && st().outRoom === room; };
  E2E.setTakenOff = (room, out) => { const s = st(); if (!!out === (s.outRoom === room)) return; if (out) s.outRoom = room; else delete s.outRoom; put(s); };
  /** A message this page asks the flip phone to send, with the proof that this page has the key (made whenever it has one, also while encryption is off). */
  E2E.signOut = async (o) => {
    try {
      const p = await outProof(state().ring, outMessage(o.to, o.body, o.imageUrl, o.attachmentType, o.attachmentUrl, o.sendAt));
      return p ? Object.assign({}, o, { p }) : o;
    } catch (e) { return o; }
  };
  E2E.shown = (body) => (isToken(body) ? LOCKED_NOTE : body);
  /** A message this page could not open: the locked words are kept (to open once the key is here), a plain note is shown meanwhile. */
  E2E.markLocked = (m) => {
    if (!m) return m;
    if (isToken(m.body)) { m.locked = m.body; m.body = LOCKED_NOTE; sawToken(); }
    if (isToken(m.contactName)) { m.lockedName = m.contactName; m.contactName = null; }
    return m;
  };
  /** Opens every message that is still locked. The number opened. */
  E2E.reopen = async (list) => {
    const r = state().ring;
    if (!r || !list) return 0;
    let n = 0;
    await Promise.all(list.map(async (m) => {
      if (!m) return;
      if (m.lockedName) { const p = await openText(r, m.lockedName); if (p != null) { m.contactName = p; delete m.lockedName; } }
      if (!m.locked) return;
      const p = await openText(r, m.locked);
      if (p == null) return;
      m.body = p;
      delete m.locked;
      n++;
    }));
    return n;
  };
  E2E.isLockedNote = (s) => typeof s === "string" && s.indexOf(LOCKED_PREFIX) >= 0;
  E2E.status = () => {
    const room = curRoom();
    if (!room) return "Not connected to a flip phone";
    if (E2E.takenOff()) return "This page was taken off the flip phone's list, so it gets no messages. Use a new Pairing Code from the flip to pair it again (button below).";
    if (pairing || st().pendCode) return pairProblem || "Getting the key from the flip phone... (the flip must be on and online)";
    const s = state();
    if (!s.ring) {
      const ask = st().askState || "";
      if (ask === NEW_FLIP) return "The flip phone was reset and has a new key. Use a new Pairing Code from the flip to get it (button below).";
      if (ask === "denied") return "The flip phone said no to this page. To read locked messages, use a new Pairing Code from the flip.";
      if (ask === "held") return "Waiting for the OK on the flip phone (Settings > Flip Relay > A device is waiting for your OK)";
      return s.on ? "On. Getting the key from the flip phone... (the flip must be on and online)" : "Off. This page gets the key by itself.";
    }
    return s.on ? "On. Words, pictures and voice messages are locked, and this page has the key." : "Off. This page already has the key, so it is ready when encryption turns on.";
  };
  /** The line under Settings > Flip phone > Pair again: where encryption stands, and that pairing again is safe. */
  E2E.line = () => {
    if (!curRoom() || E2E.needsCode()) return E2E.status();
    const s = state();
    return (!s.ring ? "Getting the encryption key from the flip phone" : s.on ? "Encryption is on" : "Encryption is ready") + ". You can use a new Pairing Code any time: nothing here is erased";
  };
  /** The flip phone holds this page's request for its owner's OK, or said no: a Pairing Code from the flip also gives the key. */
  E2E.needsCode = () => { const s = state(); const ask = st().askState || ""; return E2E.takenOff() || ask === NEW_FLIP || (!s.ring && (ask === "held" || ask === "denied")); };

  const NO_KEY = "Not sent yet: this page is still getting the key from the flip phone. Try again in a minute.";
  const NEW_FLIP = "newflip"; // askState when the flip's box comes from another flip key than the one this page paired with (the flip was reset)
  function refused(text) {
    const now = Date.now();
    if (now - lastRefused < 10000) return;
    lastRefused = now;
    try { if (cfg) cfg.notice(text || noKey()); } catch (e) { /* no notice */ }
  }
  E2E.tellNoKey = () => refused(noKey());
  function noKey() {
    if (E2E.takenOff()) return "Not sent: this page was taken off the flip phone's list. Pair it again in Settings > Flip phone > Pair again.";
    return st().askState === NEW_FLIP ? "Not sent: the flip phone was reset and has a new key. Use a new Pairing Code: Settings > Flip phone > Pair again." : NO_KEY;
  }

  // ---------- every request to the cloud: locked on the way out, opened on the way in
  const DB = 1, FILES = 2;
  function kindOf(u) {
    let h;
    try { h = new URL(u, G.location.href).hostname; } catch (e) { return 0; }
    if (h.endsWith(".firebaseio.com") || h.endsWith(".firebasedatabase.app")) return DB;
    if (h === "firebasestorage.googleapis.com") return FILES;
    return 0;
  }
  function roomPath(u) {
    let p;
    try { p = decodeURIComponent(new URL(u).pathname); } catch (e) { return null; }
    if (p.endsWith(".json")) p = p.slice(0, -5);
    const s = p.split("/").filter((x) => x);
    if (s.length < 2 || s[0] !== "rooms") return null;
    return s.slice(2);
  }
  function uploadName(u) { try { return new URL(u).searchParams.get("name"); } catch (e) { return null; } }
  function lockedFileName(n) { return !!n && (n.startsWith("attachments/") || n.startsWith("voicemails/") || n.startsWith("voicemailArchive/")); }
  function isDownload(u) { try { return new URL(u).searchParams.get("alt") === "media"; } catch (e) { return false; } }
  function clean(h) { const x = new Headers(h); x.delete("content-length"); x.delete("content-encoding"); return x; }

  const realFetch = G.fetch.bind(G);
  E2E.realFetch = realFetch;
  G.fetch = async function (input, init) {
    if (!E2E.active()) return realFetch(input, init);
    const url = typeof input === "string" ? input : (input instanceof URL ? input.href : null);
    const kind = url ? kindOf(url) : 0;
    if (!kind) return realFetch(input, init);
    const s = state(), r = s.ring, lock = r ? sealing(r) : s.mustLock;
    const method = String((init && init.method) || "GET").toUpperCase();
    const writes = !!init && init.body != null && method !== "GET" && method !== "DELETE";
    let opts = init;
    if (writes && kind === DB && typeof init.body === "string") {
      const path = roomPath(url);
      // the note shown for a message this page could not open never goes out as a text (forwarded, or sent again)
      if (path && path[0] === "messages" && newWords(path) && E2E.isLockedNote(init.body)) {
        refused("Not sent: that message is locked on this page, so it can't be sent on.");
        throw new TypeError("Not sent: a locked message");
      }
      if (path && lock) {
        let b;
        try { b = await sealJsonText(r, init.body, path); } catch (e) {
          if (path[0] === "messages") refused(); // drafts wait quietly
          throw new TypeError("Not sent: this page does not have the key yet");
        }
        if (b !== init.body) opts = Object.assign({}, init, { body: b });
      }
    } else if (writes && kind === FILES && lock && lockedFileName(uploadName(url))) {
      if (!r) { refused(); throw new TypeError("Not sent: this page does not have the key yet"); }
      const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      if (!isSealedFile(bytes)) opts = Object.assign({}, init, { body: await sealFile(r, bytes) });
    }
    const res = await realFetch(input, opts);
    if (!res.ok || !r) return res; // no keys: nothing can be opened
    try {
      if (kind === DB) {
        const text = await res.clone().text();
        if (text.indexOf(TOKEN) < 0) return res;
        const opened = await openJsonText(r, text);
        return opened === text ? res : new Response(opened, { status: res.status, statusText: res.statusText, headers: clean(res.headers) });
      }
      if (kind === FILES && isDownload(url)) {
        const buf = new Uint8Array(await res.clone().arrayBuffer());
        if (!isSealedFile(buf)) return res;
        const plain = await openFile(r, buf);
        return new Response(plain, { status: 200, statusText: "OK", headers: clean(res.headers) });
      }
    } catch (e) { /* cannot be opened here: the answer goes on as it came */ }
    return res;
  };

  // live updates: each event is opened before the page sees it, in the order they came
  if (G.EventSource) {
    const RealES = G.EventSource;
    class E2eEventSource extends RealES {
      constructor(url, conf) {
        super(url, conf);
        this._e2eChain = Promise.resolve();
        this._e2eDb = kindOf(String(url)) === DB;
      }
      addEventListener(type, fn, opts) {
        if (this._e2eDb && (type === "put" || type === "patch") && typeof fn === "function" && E2E.active()) {
          const self = this;
          return super.addEventListener(type, (ev) => {
            self._e2eChain = self._e2eChain.then(async () => {
              const r = state().ring;
              let data = ev.data;
              if (r && typeof data === "string" && data.indexOf(TOKEN) >= 0) data = await openJsonText(r, data);
              fn.call(self, data === ev.data ? ev : { type: ev.type, data, lastEventId: ev.lastEventId, origin: ev.origin, target: self, currentTarget: self });
            }).catch(() => { /* one event that could not be handled: the next ones still are */ });
          }, opts);
        }
        return super.addEventListener(type, fn, opts);
      }
    }
    G.EventSource = E2eEventSource;
  }

  // ---------- pictures, videos, voice and contact files: shown from an opened copy (only while encryption is in use)
  function isStorageUrl(u) { return typeof u === "string" && u.startsWith("https://firebasestorage.googleapis.com/"); }
  /** A file that this page could open itself: encryption in use here and the key is here (without a key, files load as before). */
  function mine(u) { const s = state(); return isStorageUrl(u) && !!s.ring && engaged(s); }
  const blobs = new Map(), ready = new Map(), types = new Map(); // file address -> its opened copy (promise / once there / its kind)
  function openedUrl(url) {
    let p = blobs.get(url);
    if (p) { blobs.delete(url); blobs.set(url, p); return p; } // the most recently used stay
    p = G.fetch(url).then((res) => (res.ok ? res.blob() : null)).then((b) => {
      if (!b) { blobs.delete(url); return null; } // tried again next time
      const u = URL.createObjectURL(b);
      ready.set(url, u);
      types.set(url, b.type || "");
      return u;
    }).catch(() => { blobs.delete(url); return null; });
    blobs.set(url, p);
    while (blobs.size > 150) {
      const first = blobs.keys().next().value, old = blobs.get(first);
      blobs.delete(first);
      ready.delete(first);
      types.delete(first);
      old.then((u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 5 * 60 * 1000); });
    }
    return p;
  }
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  E2E.setSrc = (el, url) => {
    if (!el) return Promise.resolve();
    if (!mine(url)) { delete el.dataset.e2eWant; el.src = url; return Promise.resolve(); }
    el.dataset.e2eWant = url;
    const p = openedUrl(url), now = ready.get(url);
    if (now) { el.src = now; return Promise.resolve(); }
    return p.then((b) => { if (el.dataset.e2eWant === url) el.src = b || url; });
  };
  // a picture or video is opened only once it is on the screen (or close to it), like the browser's own lazy loading
  let io = null;
  const watched = new Set();
  function lazy(el, url) {
    el.dataset.e2eWant = url;
    if (ready.has(url)) { openedUrl(url); el.src = ready.get(url); return; }
    if (!G.IntersectionObserver) { E2E.setSrc(el, url); return; }
    if (!io) {
      io = new IntersectionObserver((entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          io.unobserve(en.target);
          watched.delete(en.target);
          const u = en.target.dataset.e2eWant;
          if (u) E2E.setSrc(en.target, u);
        }
      }, { rootMargin: "800px 0px" });
    }
    io.observe(el);
    watched.add(el);
    if (watched.size > 400) for (const w of watched) if (!w.isConnected) { io.unobserve(w); watched.delete(w); }
  }
  E2E.lazySrc = (el, url) => { if (!el) return; if (mine(url)) lazy(el, url); else el.src = url; };
  let mo = null;
  function watchPage() {
    if (mo || !G.MutationObserver) return;
    const fix = (n) => { const u = n.getAttribute("data-e2e-src"); n.removeAttribute("data-e2e-src"); if (u) lazy(n, u); };
    mo = new MutationObserver((list) => {
      for (const rec of list) {
        for (const n of rec.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.hasAttribute("data-e2e-src")) fix(n);
          n.querySelectorAll("[data-e2e-src]").forEach(fix);
        }
      }
    });
    mo.observe(G.document.documentElement, { childList: true, subtree: true });
  }
  /** For HTML written by the page: src="..." as before, or (encryption in use) filled in once the file is opened. */
  E2E.srcAttr = (url) => {
    if (!mine(url)) return `src="${esc(url == null ? "" : url)}"`;
    watchPage();
    return `data-e2e-src="${esc(url)}"`;
  };
  /** new Audio(url), but able to play a locked file. */
  E2E.audio = (url) => {
    if (!mine(url)) return new Audio(url);
    const a = new Audio();
    const loaded = E2E.setSrc(a, url);
    const play = a.play.bind(a);
    a.play = () => loaded.then(() => play());
    return a;
  };
  function extOf(type, name) {
    const t = String(type || "");
    const e = t.includes("jpeg") ? "jpg" : t.includes("png") ? "png" : t.includes("gif") ? "gif" : t.includes("webp") ? "webp" : t.includes("mp4") ? "mp4"
      : t.includes("3gpp") ? "3gp" : t.includes("mpeg") ? "mp3" : t.includes("amr") ? "amr" : t.includes("wav") ? "wav" : t.includes("ogg") ? "ogg"
        : t.includes("vcard") ? "vcf" : "";
    return e && !new RegExp("\\." + e + "$", "i").test(name) ? name + "." + e : name;
  }
  /** Saves a file to Downloads: the opened copy when encryption is in use. */
  E2E.download = (url, name) => {
    if (!mine(url)) { G.open(url, "_blank"); return; }
    openedUrl(url).then((b) => {
      if (!b) { refused("Couldn't open that file on this page."); return; }
      const d = G.document.createElement("a");
      d.href = b;
      d.download = extOf(types.get(url), String(name || "file").replace(/[^\w .-]+/g, "").trim().slice(0, 40) || "file");
      G.document.body.appendChild(d);
      d.click();
      d.remove();
    });
  };
  /** Opens a picture or video in a new tab: the opened copy when encryption is in use. */
  E2E.openTab = (url) => {
    if (!mine(url)) { G.open(url, "_blank"); return; }
    const w = G.open("", "_blank"); // opened right away, so the browser does not block it
    openedUrl(url).then((b) => { if (!w) return; if (b) w.location.href = b; else w.close(); });
  };
  // a link to a file (contact cards): opened here, then saved
  G.document.addEventListener("click", (ev) => {
    const a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!a || !mine(a.href)) return;
    ev.preventDefault();
    E2E.download(a.href, a.textContent || "file");
  }, true);
  /** Whether pictures and files go through this page (so the page can tell a file that is still opening from a broken one). */
  E2E.opensFiles = (u) => mine(u);
  // ---------- getting the keys from the flip phone
  function sleep(ms) { return new Promise((res) => setTimeout(res, ms)); }
  async function getJson(room, path) {
    const r = await realFetch(cfg.url(room, path));
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  async function deviceKeys() {
    const s = st();
    if (s.devPriv && s.devPub) return { priv: s.devPriv, pub: s.devPub };
    const k = await newKeyPair();
    const t = st();
    t.devPriv = k.priv;
    t.devPub = k.pub;
    put(t);
    return k;
  }
  function saveRing(room, ring, flipPub) {
    const s = st();
    s.room = room;
    s.ring = ring.raw;
    s.stateRoom = room;
    s.roomOn = ring.on;
    if (flipPub) s.flipPub = flipPub;
    put(s);
  }
  /** fresh: called right after joining, before this page has switched to that room (so the room is not compared yet). */
  async function pairNow(fresh) {
    if (pairing || !cfg) return;
    pairing = true;
    try {
      const s = st(), room = s.pendRoom, code = s.pendCode;
      if (!room || !code) return;
      if ((!fresh && room !== curRoom()) || Date.now() - (s.pendAt || 0) > 24 * 3600000) {
        const t = st(); delete t.pendRoom; delete t.pendCode; delete t.pendAt; put(t);
        return;
      }
      const uid = await cfg.uid();
      if (!uid) { pairProblem = "Can't get the key yet: no connection. It tries again by itself."; return; }
      const kp = await deviceKeys();
      const mk = await pairMacKey(code);
      const req = { pub: kp.pub, mac: await mac(mk, reqMessage(room, uid, kp.pub)), name: cfg.name(), dev: devId(), at: Date.now() };
      const until = Date.now() + 10 * 60000;
      let asked = false;
      while (Date.now() < until) {
        try {
          if (!asked) {
            asked = (await realFetch(cfg.url(room, "e2e/req/" + uid), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) })).ok;
            if (asked) { const t0 = st(); t0.askedAt = Date.now(); t0.askState = "asked"; put(t0); }
          }
          if (asked && await takeBox(room, uid)) { pairProblem = null; return; }
        } catch (e) { /* offline for a moment: try again */ }
        await sleep(3000);
      }
      pairProblem = "The flip phone hasn't sent the key yet. Keep it on and online; this page keeps asking by itself.";
    } catch (e) {
      pairProblem = "Couldn't get the key yet: " + (e && e.message ? e.message : e) + ". It tries again by itself.";
    } finally {
      pairing = false;
    }
  }
  function devId() { try { return cfg && cfg.dev ? String(cfg.dev()) : ""; } catch (e) { return ""; } }
  /**
   * This page's box from the flip, if there is one it can trust: from the flip key it already knows; else, while a code pairing waits,
   * one signed with that code; else (paired before, no code) the first one in this room. True = keys saved.
   */
  async function takeBox(room, uid) {
    const b = await getJson(room, "e2e/box/" + uid).catch(() => null);
    if (!b || !b.flip || !b.data) return false;
    const s = st();
    const known = s.room === room ? s.flipPub : null;
    const code = s.pendRoom === room ? s.pendCode : null;
    if (known && b.flip === known) { /* from the flip phone it paired with */ }
    else if (code) { // a fresh Pairing Code from the flip is the strongest proof: it also replaces the flip key from before (the flip was reset)
      if (!b.mac || !(await macOk(await pairMacKey(code), boxMessage(room, uid, b.flip, b.data), b.mac))) return false;
    } else if (known) { // keys from another flip key: only a new Pairing Code from the flip helps
      if (s.askState !== NEW_FLIP) { const t0 = st(); t0.askState = NEW_FLIP; put(t0); }
      return false;
    }
    if (!s.devPriv) return false;
    const ring = await boxOpen(await deviceKey(s.devPriv, b.flip), room, uid, b.data);
    if (!ring) return false;
    const t = st();
    if (code) { delete t.pendRoom; delete t.pendCode; delete t.pendAt; }
    t.askState = "";
    put(t);
    if (known && b.flip === known && ring.raw === s.ring && s.askState !== NEW_FLIP) return true; // nothing new
    const before = engaged(state());
    saveRing(room, ring, b.flip);
    keysArrived(before);
    return true;
  }
  /** New keys: open what was locked; a page whose live updates started before it could open anything reloads once. */
  function keysArrived(wasEngaged) {
    if (!engaged(state())) return; // encryption was never on here: nothing to open yet
    if (!wasEngaged || !startedEngaged) {
      try { cfg.notice("This page has the key now. It reloads to open your messages."); } catch (e) { /* no notice */ }
      setTimeout(() => G.location.reload(), 1800);
      return;
    }
    try { cfg.changed(); } catch (e) { /* the page shows it on the next update */ }
  }
  /** A locked message came in: if this page is not ready for it yet (no key, or encryption only just turned on), look now. */
  function sawToken() {
    const s = state();
    if (cfg && (!s.ring || !startedEngaged) && !refreshing && Date.now() - lastRefresh > 30000) E2E.refresh();
  }
  /** Joined with the one-way hash of a code (encryption is on at the flip): get the keys, the code is the proof. */
  E2E.startPairing = (room, code) => {
    const s = st();
    s.pendRoom = room;
    s.pendCode = normCode(code);
    s.pendAt = Date.now();
    put(s);
    pairProblem = null;
    pairNow(true);
    setTimeout(() => E2E.refresh(), 3000); // whether encryption is on there: until then nothing here is held back
  };
  /** Settings > Encryption > Get the key, on a page that is already connected: the code must be one the flip just made. */
  E2E.getKey = async (code) => {
    const room = curRoom();
    if (!room || !cfg) return "This page is not connected to a flip phone yet.";
    if (normCode(code).length < 12) return "Type the 16 characters of the Pairing Code from the flip phone.";
    const h = await pairHash(code);
    let v = null;
    try { v = await getJson(room, "pairCodes/" + h); } catch (e) { return "No connection. Try again."; }
    if (!(typeof v === "number" && v > Date.now())) return "That code was already used, has expired, or is not right. Make a new Pairing Code on the flip phone and try again.";
    realFetch(cfg.url(room, "pairCodes/" + h), { method: "DELETE" }).catch(() => { });
    E2E.startPairing(room, code);
    return null;
  };
  /**
   * Whether the flip has encryption on; this page's newest keys (a key change reaches it by itself); with no key yet, asking the flip
   * for it (it answers devices paired before, and asks its owner about any other); with a key, telling the flip which one it has.
   */
  E2E.refresh = async () => {
    if (!cfg || refreshing) return;
    refreshing = true;
    lastRefresh = Date.now();
    try {
      const room = curRoom();
      if (!room) return;
      const uid = await cfg.uid(); // signed in first: every read needs it
      if (!uid) return;
      const state0 = await getJson(room, "e2e/state").catch(() => undefined);
      if (state0 !== undefined) {
        const on = !!(state0 && state0.on), ever = !!(state0 && (state0.ever || state0.on)), s = st();
        if (s.stateRoom !== room || !!s.roomOn !== on || !!s.roomEver !== ever) { s.stateRoom = room; s.roomOn = on; s.roomEver = ever; put(s); }
      }
      await deviceKeys();
      await takeBox(room, uid);
      const now = state();
      if (now.ring && engaged(now) && !startedEngaged) { // encryption just turned on: the live updates must start again to open things
        startedEngaged = true;
        try { cfg.notice("Encryption is on now. This page reloads to open your messages."); } catch (e) { /* no notice */ }
        setTimeout(() => G.location.reload(), 1800);
        return;
      }
      if (!now.ring) await ask(room, uid);
      else await has(room, uid, now.ring);
    } catch (e) {
      /* offline: next time */
    } finally {
      refreshing = false;
    }
  };
  /** No key yet: ask the flip phone (again after 30 minutes if nothing came), and note whether the flip holds it for its owner's OK. */
  async function ask(room, uid) {
    const s = st();
    if (s.pendCode && s.pendRoom === room) return; // the code pairing asks by itself
    if (s.askState === NEW_FLIP) return; // the flip was reset: only a new Pairing Code from it helps
    const q = await getJson(room, "e2e/req/" + uid).catch(() => undefined);
    if (q === undefined) return; // offline
    const askState = !q ? "" : q.denied ? "denied" : q.held ? "held" : "asked";
    if ((s.askState || "") !== askState) { const t = st(); t.askState = askState; put(t); }
    if (q && (askState !== "asked" || Date.now() - (s.askedAt || 0) < 30 * 60000)) return; // waiting already
    const kp = await deviceKeys();
    const req = { pub: kp.pub, name: cfg.name(), dev: devId(), at: Date.now() };
    const r = await realFetch(cfg.url(room, "e2e/req/" + uid), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) });
    if (r.ok) { const t = st(); t.askedAt = Date.now(); t.askState = "asked"; put(t); }
  }
  /** Tells the flip which key this page has (when it changes, and a few times a day): it waits for every device before turning on. */
  async function has(room, uid, ring) {
    const s = st(), mark = room + "|" + ring.cur + "|" + devId() + "|" + uid;
    if (s.hasSent === mark && Date.now() - (s.hasAt || 0) < 6 * 3600000) return;
    const body = { dev: devId(), kid: ring.cur, at: Date.now(), b: typeof cfg.build === "function" ? cfg.build() : (cfg.build || 0) };
    const r = await realFetch(cfg.url(room, "e2e/has/" + uid), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) { const t = st(); t.hasSent = mark; t.hasAt = Date.now(); put(t); }
  }
  missingHook = () => { if (cfg && !refreshing && Date.now() - lastRefresh > 30000) E2E.refresh(); };

  /** From app.js once it is ready: how to reach the cloud, who this page is, how to tell the user, what to do when keys change. */
  E2E.init = (c) => {
    cfg = c;
    cache = null;
    startedEngaged = engaged(state()); // the live updates opened from now on go through this page's opener only when this is true
    setTimeout(() => { if (st().pendCode) pairNow(); }, 5000);
    setTimeout(() => E2E.refresh(), 15000);
    setInterval(() => { if (!state().ring || Date.now() - lastRefresh > 9 * 60000) E2E.refresh(); }, 3 * 60000); // no key yet: every 3 minutes
  };
})(typeof window !== "undefined" ? window : globalThis);
