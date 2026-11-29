/*
 * po0 防火墙加白（Surge 专用）
 * 参考 reallinzc/po0fw@7b99973 的做法重新编写，只保留 Surge 用到的部分。
 *
 * API：POST https://124.221.69.228/api/firewall/<token>/add[?slot=N]
 *   把请求源 IP 所在 /24 加入白名单，回显 {enabled, whitelist:[{ip,slot}], limit, currentIp}。
 *   - 重复请求幂等，不占新槽位。
 *   - 带 slot：本机网段顶替该槽位原有网段，永不被 FIFO 淘汰。
 *   - 403 {"code":403,"message":"IP is already pinned to another slot."}：
 *     本机网段已钉在另一个槽位，说明已经加白，按成功处理（响应不含 currentIp）。
 *   - 无效 token：400 {"code":400,"message":"serviceId is required"}。
 *
 * 参数：tokens=pgnfw_xxx[@槽位][,pgnfw_yyy[@槽位]]&skip_ssid=Wi-Fi名[,Wi-Fi名]
 *       &ssid_slot=Wi-Fi名@槽位[,Wi-Fi名@槽位]&slot_note=备注@槽位[,备注@槽位]&notify_update=0|1
 *   skip_ssid：连着这些 Wi-Fi 时不请求（家宽由路由器维护时，避免手机把家宽网段钉进自己的槽位），
 *     面板显示上次加白成功时的白名单。
 *   ssid_slot：连着这些 Wi-Fi 时，所有 token 改写对应槽位，代替 token 的 @槽位；skip_ssid 优先。
 *   slot_note：面板白名单里，给对应槽位的网段后面加上备注；格式错误只在面板提示，照常请求。
 *   notify_update：填 1 时按槽位推送：槽位第一次加白成功推送当前网段，之后该槽位网段变化推送「旧 → 新」。
 */

var API = "https://124.221.69.228/api/firewall/";
var RETRY_DELAYS = [3, 8]; // 秒。网络错误和 HTTP 5xx 重试，network-changed 触发时网络可能还没就绪
var STATE_KEY = "po0fw_state";
var SIG_KEY = "po0fw_tokens"; // po0fw_state 对应的 token 配置摘要
var LAST_KEY = "po0fw_last"; // notify_update 打开时，每个槽位上次推送过的出口 /24
var BOARD_KEY = "po0fw_board"; // 每个 token 上次加白成功时的白名单，跳过请求时在面板显示
var NAME = "🛡️ po0 防火墙加白"; // 推送标题

function parseArgs(arg) {
  var out = {};
  String(arg || "")
    .split("&")
    .forEach(function (kv) {
      var i = kv.indexOf("=");
      if (i < 0) return;
      var v = kv.slice(i + 1);
      try {
        v = decodeURIComponent(v);
      } catch (e) {}
      out[kv.slice(0, i).trim()] = v;
    });
  return out;
}

// 格式不对的 token 保留为一条失败项，不静默丢弃
function parseTokens(s) {
  return String(s || "")
    .split(/[,|;\s]+/)
    .filter(Boolean)
    .map(function (t) {
      var m = t.match(/^(pgnfw_[A-Za-z0-9_-]+)(?:@(\d+))?$/);
      return m ? { token: m[1], slot: m[2] === undefined ? null : Number(m[2]) } : { bad: true, slot: null };
    });
}

// 名字@槽位（ssid_slot 的 Wi-Fi 名、slot_note 的备注），按最后一个 @ 拆分（名字里可以有 @）；
// 格式不对的条目放进 bad
function parsePairs(s) {
  var pairs = [];
  var bad = [];
  String(s || "")
    .split(",")
    .forEach(function (e) {
      e = e.trim();
      if (!e) return;
      var m = e.match(/^(.*\S)\s*@(\d+)$/);
      if (m) pairs.push({ name: m[1], slot: Number(m[2]) });
      else bad.push(e);
    });
  return { pairs: pairs, bad: bad };
}

// token 配置的摘要，不存 token 原文。换 token、增删或调整顺序后摘要改变
function sign(items) {
  var s = items
    .map(function (it) {
      return it.bad ? "!" : it.token + "@" + it.slot;
    })
    .join(",");
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// 上次的 state。token 配置变了就当没有记录；旧版本没存摘要，按配置未变处理
function readState() {
  var sig = $persistentStore.read(SIG_KEY);
  return sig && sig !== SIG ? null : $persistentStore.read(STATE_KEY);
}

// {sig, time, lists:[{whitelist, limit} 或 null]}，每个 token 一项；token 配置变了就作废
function readBoard() {
  var b = parseJson($persistentStore.read(BOARD_KEY));
  return b && b.sig === SIG && Array.isArray(b.lists) ? b : null;
}

// 加白成功的 token 换成这次的白名单，其他 token 沿用上次记录
function saveBoard(results) {
  var fresh = results.map(function (r) {
    return r.ok && r.whitelist ? { whitelist: r.whitelist, limit: r.limit } : null;
  });
  if (!fresh.some(Boolean)) return;
  var old = readBoard();
  var lists = fresh.map(function (l, i) {
    return l || (old && old.lists[i]) || null;
  });
  $persistentStore.write(JSON.stringify({ sig: SIG, time: Date.now(), lists: lists }), BOARD_KEY);
}

// 跳过请求时不能现查（API 只有会写白名单的 add），显示上次记录，不标 ←
function lastBoard() {
  var b = readBoard();
  if (!b) return "";
  var d = new Date(b.time);
  var two = function (n) {
    return (n < 10 ? "0" : "") + n;
  };
  var when = two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
  var lines = items.map(function (item, i) {
    var l = b.lists[i];
    return l ? describe(item, { ok: true, whitelist: l.whitelist, limit: l.limit }, i) : "#" + (i + 1) + " 暂无记录";
  });
  return "\n上次结果（" + when + "）：\n" + lines.join("\n");
}

function redact(s) {
  return String(s).replace(/pgnfw_[A-Za-z0-9_-]*/g, "pgnfw_***");
}

// 白名单条目和出口是否同一 /24：两边都是精确 IP 时要求相同，有一边是 /24 时比较前三段
var IPV4 = /^(\d+\.\d+\.\d+)\.\d+(\/24)?$/;
function sameC24(a, b) {
  if (!a || !b) return false;
  var x = IPV4.exec(String(a));
  var y = IPV4.exec(String(b));
  if (!x || !y) return String(a) === String(b);
  if (!x[2] && !y[2]) return x[0] === y[0];
  return x[1] === y[1];
}

function c24(ip) {
  var m = IPV4.exec(String(ip || ""));
  return m ? m[1] + ".0/24" : "";
}

function post(url) {
  return new Promise(function (resolve) {
    // policy 强制直连：全局代理模式下也让 API 看到本机真实出口
    $httpClient.post({ url: url, policy: "DIRECT", timeout: 10, body: "" }, function (err, resp, body) {
      resolve({ err: err, status: resp && resp.status, body: body });
    });
  });
}

function sleep(sec) {
  return new Promise(function (resolve) {
    setTimeout(resolve, sec * 1000);
  });
}

function parseJson(s) {
  try {
    return JSON.parse(s);
  } catch (e) {
    return null;
  }
}

// transient：网络错误、5xx（重试用尽）和 429，面板显示失败，但不改通知状态
function addOnce(item) {
  var url = API + encodeURIComponent(item.token) + "/add" + (item.slot === null ? "" : "?slot=" + item.slot);
  return post(url).then(function (r) {
    if (r.err) return { retry: true, transient: true, error: "网络错误：" + r.err };
    var data = parseJson(r.body) || {};
    if (r.status === 403 && /pinned to another slot/i.test(data.message || "")) {
      return { ok: true, conflict: true };
    }
    if (r.status === 429) return { transient: true, error: "HTTP 429 请求过于频繁" };
    if (r.status >= 500) return { retry: true, transient: true, error: "HTTP " + r.status };
    if (r.status !== 200) {
      return { error: "HTTP " + r.status + " " + (data.message || String(r.body).slice(0, 60)) };
    }
    if (data.enabled === false) return { error: "防火墙未启用" };
    if (!Array.isArray(data.whitelist)) return { error: "响应缺少 whitelist：" + String(r.body).slice(0, 60) };
    var list = data.whitelist.map(function (e) {
      return e && typeof e === "object" ? e : { ip: e, slot: null };
    });
    var ok = list.some(function (e) {
      return sameC24(e.ip, data.currentIp);
    });
    return {
      ok: ok,
      error: ok ? null : "加白未生效",
      currentIp: data.currentIp,
      whitelist: list,
      limit: data.limit,
    };
  });
}

function add(item, attempt) {
  attempt = attempt || 0;
  return addOnce(item).then(function (res) {
    if (!res.retry || attempt >= RETRY_DELAYS.length) return res;
    return sleep(RETRY_DELAYS[attempt]).then(function () {
      return add(item, attempt + 1);
    });
  });
}

// 每个 token 一段，不显示 token 本身
function describe(item, res, i) {
  var head = "#" + (i + 1) + (item.slot === null ? "" : " 📌" + item.slot) + " ";
  if (!res.ok) return head + "❌ " + redact(res.error);
  if (res.conflict) return head + "✅ 本机网段已在其他槽位";
  // 每条以 📌槽位（没有槽位时用 ·）开头，← 紧跟网段，备注放最后：
  // iPhone 上一行放不下时只有备注折到下一行，不以 📌 或 · 开头的行就是上一行的后半截
  var lines = res.whitelist.map(function (e) {
    var pinned = e.slot !== null && e.slot !== undefined;
    return (
      (pinned ? "📌" + e.slot + " " : "· ") +
      e.ip +
      (sameC24(e.ip, res.currentIp) ? " ←" : "") +
      (pinned && e.slot in noteBySlot ? " " + noteBySlot[e.slot] : "")
    );
  });
  return head + "✅ " + res.whitelist.length + "/" + res.limit + "\n" + lines.join("\n");
}

// 推送正文里每个 token 一行；只有一个 token 时不写序号
function brief(item, res, i, multi) {
  var head = (multi ? "#" + (i + 1) + " " : "") + (item.slot === null ? "" : "📌" + item.slot + " ");
  if (!res.ok) return head + "❌ " + redact(res.error);
  return head + (res.conflict ? "✅ 本机网段已在其他槽位" : "✅ 已加白");
}

function isBad(state) {
  return state === "no-token" || /(^|,)fail(,|$)/.test(state || "");
}

// state：每个 token 一项 ok/fail（暂时性错误沿用上次的值，没有上次记 ?），或 no-token。
// 只在 state 变化时通知：变成有失败时通知失败；从失败恢复到全部 ok 时通知「已恢复」。
// 首次成功、错误措辞变化都不通知；出口网段由 noteExit 按 notify_update 处理。
// bad / good：推送的 [副标题, 正文]，分别用于失败和恢复。
function finish(allOk, state, title, content, bad, good) {
  var prev = readState();
  if (state !== prev) {
    $persistentStore.write(state, STATE_KEY);
    if (isBad(state)) $notification.post(NAME, bad[0], bad[1]);
    else if (isBad(prev) && state.indexOf("?") < 0) $notification.post(NAME, good[0], good[1]);
  }
  if ($persistentStore.read(SIG_KEY) !== SIG) $persistentStore.write(SIG, SIG_KEY);
  $done({
    title: title,
    content: content,
    icon: allOk ? "checkmark.shield" : "exclamationmark.shield",
    "icon-color": allOk ? "#34C759" : "#FF3B30",
  });
}

// notify_update 打开时按槽位比较：槽位第一次加白成功推送当前网段，之后该槽位网段变化推送「旧 → 新」。
// 记录是 JSON {槽位: 网段}，不带槽位的 token 记在 "-"。用 ssid_slot 在几个槽位间切换时各比各的，不会误报。
// 旧版只存一个网段字符串，升级后当作本次各槽位的上次网段。关闭时清掉记录，下次打开重新从第一次算。
function noteExit(net, keys) {
  var raw = $persistentStore.read(LAST_KEY);
  if (!notifyUpdate) {
    if (raw) $persistentStore.write("", LAST_KEY);
    return;
  }
  if (!net) return;
  var legacy = !!raw && raw.charAt(0) !== "{";
  var last = {};
  if (legacy) {
    keys.forEach(function (k) {
      last[k] = raw;
    });
  } else if (raw) {
    try {
      last = JSON.parse(raw);
    } catch (e) {}
  }
  var fresh = [];
  var moved = [];
  var olds = [];
  keys.forEach(function (k) {
    var old = last[k];
    if (old === net) return; // 同一槽位出现多次时，第二次起已经等于 net
    if (old) {
      moved.push(k);
      if (olds.indexOf(old) < 0) olds.push(old);
    } else fresh.push(k);
    last[k] = net;
  });
  if (!fresh.length && !moved.length && !legacy) return;
  $persistentStore.write(JSON.stringify(last), LAST_KEY);
  if (moved.length) $notification.post(NAME, "🔄 出口网段已更新" + where(moved), "🌐 " + olds.join("、") + " → " + net);
  if (fresh.length) $notification.post(NAME, "✅ 已加白" + where(fresh), "🌐 出口网段 " + net);
}

function where(keys) {
  var slots = keys.filter(function (k) {
    return k !== "-";
  });
  return slots.length ? " · 📌 槽位 " + slots.join(",") : "";
}

function run(items) {
  var prev = readState();
  var prevParts = prev && prev !== "no-token" ? prev.split(",") : [];
  return Promise.all(
    items.map(function (item) {
      return item.bad ? { error: "token 格式错误：只能含字母、数字、_ 和 -，槽位写成 @数字" } : add(item);
    })
  ).then(function (results) {
    var okCount = 0;
    var exitIp = "";
    var okNet = ""; // 只取加白成功的结果，未生效时不算变化
    var okKeys = []; // 加白成功的槽位，不带槽位记 "-"
    var parts = [];
    var lines = [];
    var notes = [];
    var multi = items.length > 1;
    results.forEach(function (r, i) {
      if (r.ok) okCount++;
      if (r.currentIp) exitIp = r.currentIp;
      if (r.ok && r.currentIp) {
        okNet = c24(r.currentIp);
        okKeys.push(items[i].slot === null ? "-" : String(items[i].slot));
      }
      parts.push(r.ok ? "ok" : r.transient ? prevParts[i] || "?" : "fail");
      lines.push(describe(items[i], r, i));
      notes.push(brief(items[i], r, i, multi));
    });
    noteExit(okNet, okKeys);
    saveBoard(results);
    var n = results.length;
    var title = "po0 加白 " + okCount + "/" + n + (exitIp ? " · 出口 " + exitIp : "");
    var body = notes.join("\n") + (exitIp ? "\n🌐 出口 " + exitIp : "");
    var failTitle = multi ? "🚨 " + (n - okCount) + "/" + n + " 个 token 加白失败" : "🚨 加白失败";
    if (slotNotes.bad.length) {
      lines.push("⚠️ slot_note 格式错误：" + slotNotes.bad.join("，") + "。应写成 备注@槽位");
    }
    finish(okCount === n, parts.join(","), title, lines.join("\n"), [failTitle, body], ["🎉 已恢复", body]);
  });
}

var args = parseArgs(typeof $argument === "string" ? $argument : "");
var items = parseTokens(args.tokens);
var SIG = sign(items);
var skip = String(args.skip_ssid || "")
  .split(",")
  .map(function (s) {
    return s.trim();
  })
  .filter(Boolean);
var notifyUpdate = /^(1|true|on|yes)$/i.test(String(args.notify_update || "").trim());
var ssid = typeof $network === "object" && $network && $network.wifi ? $network.wifi.ssid : null;
var ssidSlots = parsePairs(args.ssid_slot);
var ssidSlot = null;
ssidSlots.pairs.forEach(function (p) {
  if (p.name === ssid) ssidSlot = p.slot;
});
// 槽位 → 备注，同一槽位写了多次时用最后一个
var slotNotes = parsePairs(args.slot_note);
var noteBySlot = Object.create(null);
slotNotes.pairs.forEach(function (p) {
  noteBySlot[p.slot] = p.name;
});

if (ssid && skip.indexOf(ssid) >= 0) {
  // 不请求，也不改通知状态
  $done({
    title: "po0 加白 已跳过",
    content: "当前 Wi-Fi 在 skip_ssid 里，家宽槽位由路由器维护" + lastBoard(),
    icon: "house",
    "icon-color": "#8E8E93",
  });
} else if (items.length === 0) {
  var hint = "在模块参数 tokens 里填入 pgnfw_ token";
  finish(false, "no-token", "po0 加白：未配置 token", hint, ["⚠️ 未配置 token", hint]);
} else if (ssidSlots.bad.length) {
  var msg = "ssid_slot 格式错误：" + ssidSlots.bad.join("，") + "。应写成 Wi-Fi名@槽位";
  finish(false, "fail", "po0 加白：参数错误", msg, ["⚠️ 参数错误", msg]);
} else {
  // 槽位只在本次请求里替换；SIG 仍按 token 原配置算，切换网络不会重置通知状态
  if (ssidSlot !== null) {
    items = items.map(function (it) {
      return it.bad ? it : { token: it.token, slot: ssidSlot };
    });
  }
  run(items).catch(function (e) {
    var msg = redact((e && e.message) || e);
    finish(false, "fail", "po0 加白：脚本出错", msg, ["💥 脚本出错", msg]);
  });
}
