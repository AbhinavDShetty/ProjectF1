'use client'
import { useRouter } from 'next/navigation'
import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react'
import { get } from '../api'
import { post, useAccount } from '../ui/Account'
import { PageHead, Status, useTitle } from '../ui/bits'
import { Link } from '../ui/Link'

type Details = {
  name: string; email: string; google: boolean; since: string; password: boolean; twoStep: boolean; spares: number; canTwoStep: boolean
  devices: { id: string; label: string; since: number | null; seen: number | null; here: boolean }[]; events: { at: number; what: string; device: string }[]
}
type Ask = { key: string; label: string; type?: string; auto?: string; hint?: string; min?: number; numeric?: boolean }
type Values = Record<string, string>

const when = (t: number | null) => (t ? new Date(t * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'a while ago')
const ago = (t: number | null) => { if (!t) return 'a while ago'; const m = (Date.now() / 1000 - t) / 60; return m < 65 ? 'in the last hour' : m < 1440 ? `${Math.round(m / 60)} hours ago` : m < 2880 ? 'yesterday' : `${Math.floor(m / 1440)} days ago` }

/** One setting: what it is now, and a form that opens under it. */
function Row({ name, value, action, asks = [], send, onSend, danger, note, children, busy }: { name: string; value: ReactNode; action?: string; asks?: Ask[]; send?: string; onSend?: (v: Values) => Promise<boolean | void>; danger?: boolean; note?: ReactNode; children?: ReactNode; busy?: boolean }) {
  const [open, setOpen] = useState(false), [v, setV] = useState<Values>({}), [err, setErr] = useState(''), [wait, setWait] = useState(false)
  const go = async (e: FormEvent) => {
    e.preventDefault()
    if (wait) return
    setWait(true); setErr('')
    try { const stay = await onSend!(v); setV({}); if (!stay) setOpen(false) } catch (x) { setErr((x as Error).message) }
    setWait(false)
  }
  return (
    <div className={'setrow' + (open ? ' on' : '')}>
      <div><h3>{name}</h3><div className="setval">{value}</div></div>
      {action && <button className="mini" aria-expanded={open} disabled={busy} onClick={() => { setOpen(!open); setErr(''); setV({}) }}>{open ? 'Cancel' : action}</button>}
      {open && <form onSubmit={go}>
        {note && <p>{note}</p>}
        {asks.map((a, i) => <label className="lfield" key={a.key}><span>{a.label}</span><input type={a.type ?? 'text'} required minLength={a.min} maxLength={a.type === 'email' ? 254 : 128} inputMode={a.numeric ? 'numeric' : undefined} autoComplete={a.auto ?? 'off'} autoCapitalize="none" spellCheck={false} autoFocus={!i} value={v[a.key] ?? ''} onChange={(e) => setV({ ...v, [a.key]: e.target.value })} />{a.hint && <small>{a.hint}</small>}</label>)}
        {err && <p className="formmsg bad" role="alert">{err}</p>}
        <button className={'slant' + (danger ? ' danger' : '')} disabled={wait}>{wait ? 'One moment…' : send}</button>
      </form>}
      {children}
    </div>
  )
}

/** Spare codes are shown once, right after they are made. */
function Spares({ codes, done }: { codes: string[]; done: () => void }) {
  const [copied, setCopied] = useState(false)
  return <div className="spares"><p><b>Save these spare codes now.</b> Each one signs you in once if you lose your phone. We cannot show them again, and without your phone or a spare code nobody can open your account.</p>
    <ul>{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
    <div className="controls"><button className="mini" onClick={() => navigator.clipboard.writeText(codes.join('\n')).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy them'}</button><button className="slant" onClick={done}>I have saved them</button></div></div>
}

const Qr = ({ rows }: { rows: string[] }) => <svg className="qr" viewBox={`-3 -3 ${rows.length + 6} ${rows.length + 6}`} role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges"><rect x={-3} y={-3} width="100%" height="100%" fill="#fff" /><path fill="#000" d={rows.flatMap((r, y) => [...r].map((c, x) => (c === '1' ? `M${x} ${y}h1v1h-1z` : ''))).join('')} /></svg>

export default function Account() {
  const { ready, user, refresh, signOut } = useAccount(), router = useRouter()
  const [d, setD] = useState<Details | null>(null), [err, setErr] = useState(''), [msg, setMsg] = useState('')
  const [moving, setMoving] = useState<{ ticket: string; to: string; console: boolean } | null>(null), [setup, setSetup] = useState<{ secret: string; link: string; qr: string[] } | null>(null), [spares, setSpares] = useState<string[] | null>(null)
  const [code, setCode] = useState(''), [bad, setBad] = useState('')
  useTitle('Your account')
  const load = useCallback(() => get<Details>('/account').then(setD, (e: Error) => setErr(e.message)), [])
  useEffect(() => { if (user) void load() }, [user?.name, load]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready && !user) router.replace('/login?next=/account') }, [ready, user, router])
  if (!d || !user) return <div className="pagehead"><Status error={err} what="your account" /></div>

  const proof: Ask[] = [...(d.password ? [{ key: 'password', label: 'Your password', type: 'password', auto: 'current-password' }] : []), ...(d.twoStep ? [{ key: 'code', label: 'Two-step code', auto: 'one-time-code', hint: 'From your phone, or a spare code' }] : [])]
  const act = (path: string, say: string) => async (v: Values) => { setMsg(''); await post('/account/' + path, v); await load(); setMsg(say) }
  const small = (job: () => Promise<void>) => async (e: FormEvent) => { e.preventDefault(); setBad(''); try { await job(); setCode('') } catch (x) { setBad((x as Error).message) } }
  const codeForm = (label: string, button: string, job: () => Promise<void>, stop: () => void) => <form className="codeline" onSubmit={small(job)}><label className="lfield codebox"><span>{label}</span><input inputMode="numeric" autoComplete="one-time-code" required maxLength={6} pattern="\d{6}" placeholder="000000" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></label>{bad && <p className="formmsg bad" role="alert">{bad}</p>}<div className="controls"><button className="slant">{button}</button><button type="button" className="mini" onClick={() => { stop(); setBad(''); setCode('') }}>Cancel</button></div></form>
  const others = d.devices.filter((x) => !x.here)
  return (
    <>
      <PageHead title="Your account"><p>Member since {new Date(d.since).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}. <Link href="/streak">See your streak</Link></p></PageHead>
      <div className="wrap acct">
        <p className={msg ? 'formmsg good' : 'formmsg'} role="status">{msg}</p>
        <section><h2>Details</h2>
          <Row name="Username" value={d.name} action="Change" send="Save username" asks={[{ key: 'name', label: 'New username', auto: 'username', min: 3, hint: '3 to 20 letters, numbers, dots, dashes or underscores' }]}
            onSend={async (v) => { await post('/account/name', v); await refresh(); await load(); setMsg('Your username is changed.') }} />
          <Row name="Email" value={d.email} action={moving ? undefined : 'Change'} send="Send a code there" asks={[{ key: 'email', label: 'New email', type: 'email', auto: 'email' }, ...proof]}
            onSend={async (v) => { const r = await post('/account/email', v); setMoving({ ticket: r.ticket as string, to: v.email, console: !!r.console }) }}>
            {moving && <>{moving.console && <p className="localnote">No email service is set up yet, so the code is printed in the window running the data server.</p>}{codeForm(`Code sent to ${moving.to}`, 'Confirm new email', async () => { await post('/account/email/confirm', { ticket: moving.ticket, code }); setMoving(null); await refresh(); await load(); setMsg('Your email is changed.') }, () => setMoving(null))}</>}
          </Row>
          <Row name="Google" value={d.google ? 'Connected. You can sign in with Google.' : 'Not connected'} />
        </section>

        <section><h2>Safety</h2>
          {d.password ? <Row name="Password" value="Set" action="Change" send="Save password" note="Other devices will be signed out." asks={[proof[0], { key: 'new', label: 'New password', type: 'password', auto: 'new-password', min: 10, hint: 'At least 10 characters' }, ...proof.slice(1)]} onSend={act('password', 'Your password is changed, and other devices are signed out.')} />
            : <Row name="Password" value={<>None, you sign in with Google. To add one, sign out and choose &ldquo;Forgot password?&rdquo;.</>} />}
          <Row name="Two-step sign-in" value={d.twoStep ? `On. ${d.spares} spare ${d.spares === 1 ? 'code' : 'codes'} left.` : d.canTwoStep ? 'Off. Turn it on so that a stolen password is not enough to get in.' : 'Not available on this site yet'}
            action={!d.canTwoStep || setup || spares ? undefined : d.twoStep ? 'Turn off' : 'Turn on'} danger={d.twoStep} send={d.twoStep ? 'Turn off' : 'Continue'} asks={proof} note={d.twoStep ? 'Your account will only be protected by your password.' : 'You need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 1Password.'}
            onSend={async (v) => { setMsg(''); if (d.twoStep) { await post('/account/two-step/off', v); await load(); setMsg('Two-step sign-in is off.') } else setSetup((await post('/account/two-step/start', v)) as unknown as typeof setup) }}>
            {setup && <div className="twosetup"><Qr rows={setup.qr} /><div><p>Scan this with your authenticator app, or <a href={setup.link}>open it on this phone</a>. You can also type in this key:</p><code>{setup.secret.match(/.{4}/g)!.join(' ')}</code>
              {codeForm('Code from the app', 'Turn on', async () => { const r = await post('/account/two-step/on', { code }); setSetup(null); setSpares(r.spares as string[]); await load() }, () => setSetup(null))}</div></div>}
            {spares && <Spares codes={spares} done={() => { setSpares(null); setMsg('Two-step sign-in is on.') }} />}
          </Row>
          {d.twoStep && !spares && <Row name="Spare codes" value="Making new ones cancels the old ones." action="Make new ones" send="Make new codes" asks={proof} onSend={async (v) => { setSpares((await post('/account/two-step/spares', v)).spares as string[]); await load() }} />}
          <p className="safe">Apex never asks for your password or a code by email, chat or phone, and our emails never contain links. Someone who does is trying to get into your account.</p>
        </section>

        <section><h2>Signed-in devices</h2>
          <ul className="devs">{d.devices.map((x) => <li key={x.id}><div><b>{x.label}</b><span>{x.here ? 'This device' : `Last used ${ago(x.seen)}`}, signed in {when(x.since)}</span></div>{!x.here && <button className="mini" onClick={async () => { await post('/account/devices/end', { id: x.id }); await load() }}>Sign out</button>}</li>)}</ul>
          <div className="controls">{others.length > 0 && <button className="mini" onClick={async () => { await post('/account/devices/end', {}); await load(); setMsg('Every other device is signed out.') }}>Sign out all others</button>}<button className="mini" onClick={() => signOut()}>Sign out here</button></div>
        </section>

        <section><h2>Recent activity</h2>
          <ul className="devs log">{d.events.map((x, i) => <li key={i}><div><b>{x.what}</b><span>{x.device}</span></div><time>{when(x.at)}</time></li>)}</ul>
          <p>Something you do not recognise? Change your password, then sign out the other devices.</p>
        </section>

        <section><h2>Your data</h2>
          <Row name="Download" value={<>Everything we keep about you, in one file. <a href="/api/account/data" download>Download your data</a></>} />
          <Row name="Delete account" value="Removes your account, streak and podium picks for good." action="Delete" danger send="Delete my account for good" asks={[{ key: 'name', label: `Type your username, ${d.name}, to confirm` }, ...proof]} onSend={async (v) => { await post('/account/delete', v); location.assign('/') }} />
        </section>
      </div>
    </>
  )
}
