"use client";

// Following several meters: the picker above each tab, and the list under Alerts.
import { useState } from "react";
import { t } from "../lib/i18n.js";
import { api } from "./api.js";
import { useAction } from "./account.js";
import { Item, tl } from "./parts.js";

// Which meter this browser showed last.
export const chosenMeter = {
  get: () => { try { return localStorage.meter || null; } catch { return null; } },
  set: (id) => { try { if (id) localStorage.meter = id; else localStorage.removeItem("meter"); } catch {} },
};

const label = (m) => m.name || m.account;
export const meterName = (data) => label(data.meters.find((m) => m.id === data.meter));

const amount = (m) => (m.amount === null ? t("No amount") : m.type === "postpaid" ? t("{amount} TL to pay", { amount: tl(m.amount) }) : `${tl(m.amount)} TL`);

// Only there for people with more than one meter.
export function MeterPicker({ data, loading, onPick }) {
  const [open, setOpen] = useState(false);
  const { run } = useAction();
  const meters = data.meters || []; // missing for a moment if the app is updated before the Worker
  const current = meters.find((m) => m.id === data.meter);
  if (meters.length < 2 || !current) return null;
  const lowElsewhere = meters.some((m) => m.low && m !== current);
  return (
    <div className="mp" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <button className="mp-head" aria-expanded={open} aria-controls="mp-list" onClick={() => setOpen(!open)}>
        <span className="mp-name"><span className="sr-only">{t("Meter:")} </span>{label(current)}</span>
        {lowElsewhere && !open && <span className="mp-low">{t("Another is low")}</span>}
        <Chevron up={open} />
      </button>
      {open && (
        <ul id="mp-list" className="mp-list">
          {meters.map((m) => (
            <li key={m.id}>
              <button aria-current={m === current ? "true" : undefined} disabled={loading} onClick={() => run(async () => { if (m !== current) await onPick(m.id); setOpen(false); })}>
                <span className="grow"><b>{label(m)}</b>{m.name && <small>{m.account}</small>}</span>
                <span className="mp-amount">{amount(m)}{m.low && <small className="mp-low">{t("Low")}</small>}</span>
                <Tick on={m === current} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Under Alerts: name, remove and add.
export function Meters({ data, icon, onChanged, onAdd }) {
  const [editing, setEditing] = useState(null); // a meter's id
  const meters = data.meters || [];
  return (
    <>
      <h2>{meters.length > 1 ? t("Your meters") : t("Your meter")}</h2>
      <div className="list">
        {meters.map((m) => (editing === m.id
          ? <EditMeter key={m.id} m={m} onChanged={onChanged} onClose={() => setEditing(null)} />
          : <Item key={m.id} icon={icon} title={label(m)} sub={`${m.name ? `${m.account}, ` : ""}${m.type === "postpaid" ? t("postpaid") : t("prepaid")}`} right={<button className="link" aria-label={t("Edit {name}", { name: label(m) })} onClick={() => setEditing(m.id)}>{t("Edit")}</button>} />))}
      </div>
      {meters.length < (data.maxMeters ?? 1)
        ? <button className="link mp-add" onClick={onAdd}>{t("Add another meter")}</button>
        : meters.length > 1 && <p className="fb-note">{t("You can follow up to {n} meters.", { n: data.maxMeters })}</p>}
    </>
  );
}

function EditMeter({ m, onChanged, onClose }) {
  const [name, setName] = useState(m.name || "");
  const [asking, setAsking] = useState(false); // about to remove
  const { busy, error, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { await api("PATCH", "meter", { meter: m.id, name }); await onChanged(); onClose(); }); };
  const remove = () => run(async () => { await api("DELETE", "meter", { meter: m.id }); onClose(); await onChanged(); });
  return (
    <form className="item-form" onSubmit={save}>
      <label htmlFor="edit-name">{t("Name for {account}", { account: m.account })}</label>
      <div className="inline"><input id="edit-name" className="field" autoComplete="off" maxLength={30} autoFocus placeholder={t("Mum's flat")} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={busy}>{t("Save")}</button></div>
      {asking && <p className="fb-note">{t("VoltWise will stop reading this meter and sending its alerts. Its history comes back if you add the number again.")}</p>}
      {error && <p className="form-err" role="alert">{error}</p>}
      <div className="gate-links">
        {asking
          ? <><button type="button" className="link danger" disabled={busy} onClick={remove}>{t("Remove")}</button><button type="button" onClick={() => setAsking(false)}>{t("Keep")}</button></>
          : <><button type="button" onClick={onClose}>{t("Cancel")}</button><button type="button" onClick={() => setAsking(true)}>{t("Remove meter")}</button></>}
      </div>
    </form>
  );
}

const Chevron = ({ up }) => <svg className={`chev ${up ? "up" : ""}`} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>;
const Tick = ({ on }) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ visibility: on ? "visible" : "hidden" }}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
