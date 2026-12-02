import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
// The full-bleed page icon. /res/icon-po0fw.png is the software center list
// icon, which is smaller and rounder (see scripts/build-icon.mjs).
import iconUrl from "../icon-po0fw.svg";
import { BuildingsIcon } from "@phosphor-icons/react/dist/csr/Buildings";
import { DeviceMobileIcon } from "@phosphor-icons/react/dist/csr/DeviceMobile";
import { GlobeSimpleIcon } from "@phosphor-icons/react/dist/csr/GlobeSimple";
import { HardDrivesIcon } from "@phosphor-icons/react/dist/csr/HardDrives";
import { HouseLineIcon } from "@phosphor-icons/react/dist/csr/HouseLine";
import { LaptopIcon } from "@phosphor-icons/react/dist/csr/Laptop";
import { Badge } from "@cloudflare/kumo/components/badge";
import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { Switch } from "@cloudflare/kumo/components/switch";
import { emptyOutput, execute, readOutput, readSettings } from "./api";
import { defaults, fieldsFor, formatNotes, noteIcons, parseNotes, type Action, type Note, type NoteIcon, type Notes,
  type Settings } from "./settings";
import { parseLog, parseStatus, type Board, type Tone } from "./status";

declare global {
  interface Window { reload_Soft_Center(): void }
}

const slots = Array.from({ length: 10 }, (_, n) => ({ value: String(n), label: String(n) }));
const intervals = [1, 2, 5, 10, 15, 30].map((n) => ({ value: String(n), label: `${n} 分钟` }));
const channels = { off: "关闭", bark: "Bark", telegram: "Telegram" };
const dots: Record<Tone, string> = {
  success: "bg-kumo-success", warning: "bg-kumo-warning", danger: "bg-kumo-danger", neutral: "bg-kumo-interact",
};
const texts: Record<Tone, string> = {
  success: "", warning: "text-kumo-warning", danger: "text-kumo-danger", neutral: "",
};
const kinds: Record<NoteIcon, { Icon: typeof GlobeSimpleIcon; label: string }> = {
  globe: { Icon: GlobeSimpleIcon, label: "其他" },
  phone: { Icon: DeviceMobileIcon, label: "手机" },
  laptop: { Icon: LaptopIcon, label: "电脑" },
  server: { Icon: HardDrivesIcon, label: "服务器" },
  office: { Icon: BuildingsIcon, label: "办公室" },
};
const kindItems = noteIcons.map((value) => {
  const { Icon, label } = kinds[value];
  return { value, label: <span className="inline-flex items-center gap-1.5"><Icon size={16} aria-hidden />{label}</span> };
});

// The header badge sums up the status line in the words Bifrost uses.
// Neutral statuses are either "⏸ 已停用" or a paused HTTP 429 backoff.
function badgeFor(status: { tone: Tone; text: string } | null) {
  if (!status) return { variant: "secondary", label: "尚未运行" } as const;
  switch (status.tone) {
    case "success": return { variant: "success", label: "运行中" } as const;
    case "warning": return { variant: "warning", label: "有警告" } as const;
    case "danger": return { variant: "error", label: "出错" } as const;
    case "neutral": return { variant: "secondary", label: /已停用/.test(status.text) ? "未启用" : "已暂停" } as const;
  }
}

type SettingInputProps = {
  id: string; label: string; value: string; placeholder: string; description?: string;
  secret?: boolean; onChange: (value: string) => void;
};

function SettingInput({ id, label, value, placeholder, description, secret, onChange }: SettingInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex min-w-0 items-end gap-2">
      <div className="min-w-0 flex-1">
        <Input id={id} label={label} value={value} placeholder={placeholder} description={description}
          type={secret && !visible ? "password" : "text"} autoComplete="off" passwordManagerIgnore={secret}
          autoCapitalize="none" spellCheck={false} onChange={(e) => onChange(e.target.value)} />
      </div>
      {secret && <Button variant="secondary" aria-controls={id} aria-pressed={visible}
        onClick={() => setVisible(!visible)}>{visible ? "隐藏" : "显示"}</Button>}
    </div>
  );
}

function SectionHead({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3">
      <h2 id={id} className="text-base font-semibold text-kumo-strong">{title}</h2>
      {children}
    </div>
  );
}

// A bay is always there; a cartridge sits in it when the slot holds a /24.
// House marks this router's home egress; a globe marks a /24 pinned by something else.
// A note swaps the globe for the icon the user chose and adds a plain line under the
// slot number: no brand colour, no filled icon, so it never reads as the router's own mark.
function Slot({ n, ip, own, note }: { n: number; ip: string | null; own: boolean; note?: Note }) {
  const Icon = own ? HouseLineIcon : kinds[note?.icon ?? "globe"].Icon;
  const text = note?.text.trim();
  // Shown in full: a clamped note could only be read on hover, which touch screens do not have.
  const label = text && <span className="text-xs [overflow-wrap:anywhere]">{text}</span>;
  return (
    <li className="flex rounded-xl border border-kumo-hairline bg-kumo-canvas p-0.5 shadow-[inset_0_2px_6px_var(--color-kumo-shadow-drop)]">
      {ip ? (
        <div key={ip} style={{ animationDelay: `${n * 60}ms` } as CSSProperties}
          className={`@container flex min-h-20 w-full flex-col justify-between gap-2 rounded-lg border bg-kumo-fill px-2 py-2 text-kumo-strong shadow-[0_1px_0_var(--color-kumo-shadow-edge)_inset] motion-safe:animate-[slot-in_360ms_cubic-bezier(.2,.8,.2,1)_both] ${own
            ? "border-kumo-brand ring-1 ring-kumo-brand" : "border-kumo-interact"}`}>
          <span className="grid gap-1 text-kumo-default">
            <span className="flex flex-wrap items-center justify-between gap-1 text-xs text-kumo-subtle">
              <span className="tabular-nums">#{n}</span>
              <span className={`inline-flex items-center gap-1 whitespace-nowrap ${own ? "font-medium text-kumo-link" : note ? "text-kumo-default" : ""}`}>
                <Icon size={16} weight={own ? "fill" : "regular"} aria-hidden />{own && "本路由器"}
              </span>
            </span>
            {label}
          </span>
          {/* One line always: the size follows the card width so 255.255.255.0/24 still fits. */}
          <span className="whitespace-nowrap text-[length:min(1rem,11cqi)] leading-tight font-semibold tabular-nums">{ip}</span>
        </div>
      ) : (
        <div className="flex min-h-20 w-full flex-col justify-between gap-2 rounded-lg border border-dashed border-kumo-line px-2 py-2 text-xs text-kumo-inactive">
          <span className="grid gap-1">
            <span className="flex items-center justify-between gap-1">
              <span className="tabular-nums">#{n}</span>
              {note && <Icon size={16} aria-hidden />}
            </span>
            {label}
          </span>
          <span>空闲</span>
        </div>
      )}
    </li>
  );
}

function SlotBoard({ board, notes }: { board: Board; notes: Notes }) {
  // Balanced rows of at most five bays: 8 slots -> 4 + 4, 12 -> 4 + 4 + 4.
  const n = board.slots.length;
  return (
    <div className="grid gap-2">
      <ol aria-label="白名单槽位" style={{ "--cols": Math.ceil(n / Math.ceil(n / 5)) } as CSSProperties}
        className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2 @2xl:grid-cols-[repeat(var(--cols),minmax(0,1fr))]">
        {board.slots.map((ip, n) => (
          <Slot key={n} n={n} ip={ip} own={n === board.own} note={n === board.own ? undefined : notes[n]} />
        ))}
      </ol>
      <p className="text-sm text-kumo-subtle">
        白名单已用 {board.used}{board.limit ? `/${board.limit}` : ""}
        {board.unpinned.length > 0 && `，未固定槽位：${board.unpinned.join("、")}`}
      </p>
    </div>
  );
}

export function App() {
  const [settings, setSettings] = useState(defaults);
  const [loaded, setLoaded] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<{ action: Action; text: string } | null>(null);
  const [running, setRunning] = useState<Action | null>(null);
  const [output, setOutput] = useState(emptyOutput);
  const logBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    Promise.all([
      readSettings().then((s) => { setSettings(s); setLoaded(true); }).catch(() => setLoadError(true)),
      readOutput(emptyOutput).then(setOutput),
    ]).finally(() => setInitializing(false));
  }, []);
  useLayoutEffect(() => {
    if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight;
  }, [output]);

  function change(key: keyof Settings, value: string) {
    setSettings((s) => ({ ...s, [key]: value }));
    setError(null);
  }
  function changeNote(n: number, patch: Partial<Note>) {
    setSettings((s) => {
      const all = parseNotes(s.po0fw_notes);
      return { ...s, po0fw_notes: formatNotes({ ...all, [n]: { ...(all[n] ?? { icon: "globe", text: "" }), ...patch } }) };
    });
    setError(null);
  }

  async function run(action: Action) {
    if (running !== null || initializing) return;
    setError(null);
    try {
      const fields = fieldsFor(action, settings);
      setRunning(action);
      await execute(action, fields, output, setOutput);
    } catch (e) {
      setError({ action, text: e instanceof Error ? e.message : "请求失败，请重试。" });
    } finally {
      setRunning(null);
    }
  }

  function input(key: keyof Settings, label: string, placeholder: string, secret = false, description?: string) {
    return <SettingInput key={key} id={key} label={label} placeholder={placeholder} secret={secret}
      description={description} value={settings[key]} onChange={(v) => change(key, v)} />;
  }
  function select(key: keyof Settings, label: string, items: typeof slots | typeof channels, description: string) {
    return <Select<string> modal={false} id={key} label={label} description={description} className="w-full"
      value={settings[key]} items={items} onValueChange={(v) => { if (v !== null) change(key, v); }} />;
  }
  function action(id: Action, label: string, variant: "primary" | "secondary" | "ghost" = "secondary", size?: "sm") {
    return <Button variant={variant} size={size} disabled={initializing || running !== null || (!loaded && (id === 1 || id === 4))}
      loading={running === id} aria-busy={running === id} aria-label={label} onClick={() => run(id)}>{label}</Button>;
  }
  function errorFor(id: Action) {
    return error?.action === id && <Banner variant="error" role="alert" title={error.text} />;
  }

  const status = output.statusAvailable && output.status ? parseStatus(output.status) : null;
  const log = parseLog(output.log);
  const badge = badgeFor(status);
  const notes = parseNotes(settings.po0fw_notes);
  // One row per slot the account has (5 until the first status), plus any slot that
  // already has a note or is chosen as this router's slot.
  const ownSlot = Number(settings.po0fw_slot);
  const noteRows = Math.max(status?.board?.slots.length ?? 5, ownSlot + 1,
    ...Object.keys(notes).map((n) => Number(n) + 1));

  return (
    <main className="@container rounded-xl border border-kumo-line bg-kumo-base text-kumo-default">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-kumo-line px-6 py-5">
        <div className="flex min-w-0 items-start gap-3">
          <img src={iconUrl} width="44" height="44" alt="" className="shrink-0" />
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold text-kumo-strong">po0 防火墙加白</h1>
              <Badge appearance="dot" variant={badge.variant}>{badge.label}</Badge>
              {settings.po0fw_version && <Badge variant="outline" className="border-kumo-line">{settings.po0fw_version}</Badge>}
            </div>
            <p className="text-sm text-kumo-subtle">把路由器公网出口所在的 /24 写进 po0 防火墙白名单的固定槽位。</p>
          </div>
        </div>
        <Button variant="secondary" onClick={() => window.reload_Soft_Center()}>返回软件中心</Button>
      </header>

      <section aria-label="运行状态" className="grid gap-4 border-b border-kumo-line px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid min-w-0 gap-0.5">
            <p className="flex items-start gap-2 text-base font-semibold text-kumo-strong">
              <span aria-hidden className={`mt-2 size-2 shrink-0 rounded-full ${dots[status?.tone ?? "neutral"]}`} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{status?.text || "尚未运行"}</span>
            </p>
            <p className="pl-4 text-sm text-kumo-subtle">
              {status ? status.time && <>检查于 <time className="tabular-nums">{status.time}</time></>
                : "启用并保存设置后，路由器会把出口网段写进固定槽位。"}
            </p>
          </div>
          {action(2, "立即更新")}
        </div>
        {errorFor(2)}
        {status?.board && <SlotBoard board={status.board} notes={notes} />}
        {status?.detail && <p className="whitespace-pre-wrap break-all rounded-lg bg-kumo-recessed px-3 py-2 text-sm text-kumo-subtle">{status.detail}</p>}
      </section>

      <section aria-labelledby="po0fw-whitelist" className="grid gap-4 border-b border-kumo-line px-6 py-5">
        <SectionHead id="po0fw-whitelist" title="加白">
          <Switch label="启用" controlFirst={false} checked={settings.po0fw_enable === "1"} disabled={!loaded}
            onCheckedChange={(checked) => change("po0fw_enable", checked ? "1" : "0")} />
        </SectionHead>
        {loadError && <Banner variant="error" role="alert" title="设置读取失败，请刷新页面重试。" />}
        <fieldset disabled={!loaded} className="grid min-w-0 gap-4">
          {input("po0fw_token", "API token", "pgnfw_...", true)}
          <div className="grid gap-4 @lg:grid-cols-2">
            {select("po0fw_slot", "固定槽位", slots, "换 IP 时只替换这个槽位")}
            {select("po0fw_interval", "检查间隔", intervals, "每次拨号成功也会立即更新")}
          </div>
        </fieldset>
      </section>

      <section aria-labelledby="po0fw-notes" className="grid gap-4 border-b border-kumo-line px-6 py-5">
        <div className="grid gap-1">
          <SectionHead id="po0fw-notes" title="槽位备注" />
          <p className="text-sm text-kumo-subtle">标在上面的槽位卡片上，只保存在路由器里，不会发给 po0。</p>
        </div>
        <fieldset disabled={!loaded} className="grid min-w-0 gap-3 @sm:gap-2">
          {Array.from({ length: noteRows }, (_, n) => n === ownSlot ? (
            <div key={n} className="grid min-h-9 grid-cols-[2rem_minmax(0,1fr)] items-center gap-2 text-sm text-kumo-subtle">
              <span className="tabular-nums">#{n}</span>
              <span className="inline-flex items-center gap-1.5">
                <HouseLineIcon size={16} weight="fill" aria-hidden />本路由器的固定槽位，自动标注
              </span>
            </div>
          ) : (
            // Below @sm the note moves under the icon picker instead of shrinking to a few characters.
            <div key={n} className="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-2 @sm:grid-cols-[2rem_minmax(0,8rem)_minmax(0,1fr)]">
              <span className="text-sm tabular-nums text-kumo-subtle">#{n}</span>
              <Select<NoteIcon> modal={false} aria-label={`槽位 ${n} 图标`} className="w-full"
                value={notes[n]?.icon ?? "globe"} items={kindItems}
                onValueChange={(v) => { if (v !== null) changeNote(n, { icon: v }); }} />
              <Input id={`po0fw_note_${n}`} aria-label={`槽位 ${n} 备注`} value={notes[n]?.text ?? ""}
                placeholder="例如 我的 iPhone" autoComplete="off" spellCheck={false} className="col-start-2 @sm:col-start-auto"
                onChange={(e) => changeNote(n, { text: e.target.value })} />
            </div>
          ))}
        </fieldset>
      </section>

      <section aria-labelledby="po0fw-notify" className="grid gap-4 border-b border-kumo-line px-6 py-5">
        <SectionHead id="po0fw-notify" title="通知">{action(4, "测试通知")}</SectionHead>
        <fieldset disabled={!loaded} className="grid min-w-0 gap-4">
          {select("po0fw_notify", "通知渠道", channels, "网段变化、连续失败 3 次、失败后恢复时各通知一次")}
          {settings.po0fw_notify === "bark" && input("po0fw_bark_url", "Bark 地址", "https://api.day.app/你的key", true)}
          {settings.po0fw_notify === "telegram" && <>
            {input("po0fw_tg_token", "Telegram Bot Token", "123456789:ABC...", true)}
            {input("po0fw_tg_chat", "Telegram Chat ID", "数字 ID，群组以 - 开头；或 @频道名")}
            {input("po0fw_tg_api", "Telegram API 地址", "留空用 https://api.telegram.org，可填自建中转")}
          </>}
          {settings.po0fw_notify !== "off" && input("po0fw_proxy", "通知代理",
            "留空直连；如 http://192.0.2.2:7890 或 socks5h://192.0.2.2:7891", false, "只用于发通知，加白请求始终直连")}
        </fieldset>
        {errorFor(4)}
      </section>

      <div className="grid gap-3 border-b border-kumo-line px-6 py-4">
        {errorFor(1)}
        <div>{action(1, "保存并应用", "primary")}</div>
      </div>

      <section aria-labelledby="po0fw-log" className="grid gap-3 px-6 py-5">
        <SectionHead id="po0fw-log" title="日志">{action(3, "清空日志", "ghost", "sm")}</SectionHead>
        {errorFor(3)}
        <div ref={logBox} role="log" aria-labelledby="po0fw-log" tabIndex={0}
          className="max-h-60 overflow-y-auto rounded-lg border border-kumo-line bg-kumo-recessed py-2 text-sm">
          {log.length ? <ol>{log.map((line, i) => (
            <li key={i} className="grid gap-x-3 px-3 py-0.5 @md:grid-cols-[auto_minmax(0,1fr)]">
              <time title={line.time} className="text-kumo-subtle tabular-nums">{line.time.replace(/^\d{4}-/, "")}</time>
              <span className={`[overflow-wrap:anywhere] ${texts[line.tone]}`}>
                {line.source && <span className="text-kumo-subtle">{line.source} </span>}{line.message}
              </span>
            </li>
          ))}</ol> : <p className="px-3 py-1 text-kumo-subtle">暂无日志</p>}
        </div>
      </section>
    </main>
  );
}
