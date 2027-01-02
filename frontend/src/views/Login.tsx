'use client'
import { useRouter } from 'next/navigation'
import { FormEvent, useEffect, useState } from 'react'
import { post, useAccount } from '../ui/Account'
import { useTitle } from '../ui/bits'
import { Link } from '../ui/Link'

type Mode = 'in' | 'up' | 'code' | 'forgot' | 'reset' | 'second'
const HEAD: Record<Mode, string> = { in: 'Sign in', up: 'Create account', code: 'Check your email', forgot: 'Reset password', reset: 'New password', second: 'Second step' }

const G = () => <svg viewBox="0 0 18 18" width="18" aria-hidden><path fill="#4285F4" d="M17.640 9.200c0-.640-.060-1.250-.160-1.840H9v3.480h4.840a4.140 4.140 0 0 1-1.800 2.720v2.260h2.920c1.700-1.570 2.680-3.880 2.680-6.620Z" /><path fill="#34A853" d="M9 18c2.430 0 4.470-.800 5.960-2.180l-2.920-2.260c-.800.540-1.840.860-3.040.860-2.340 0-4.330-1.580-5.040-3.710H.960v2.330A9 9 0 0 0 9 18Z" /><path fill="#FBBC05" d="M3.960 10.710a5.400 5.400 0 0 1 0-3.420V4.960H.960a9 9 0 0 0 0 8.080l3-2.330Z" /><path fill="#EA4335" d="M9 3.580c1.320 0 2.510.450 3.440 1.350l2.580-2.580A9 9 0 0 0 .960 4.960l3 2.330C4.670 5.160 6.660 3.580 9 3.580Z" /></svg>

/** Only follow links back into this site. */
const inside = (p: string | null) => (p && /^\/(?![/\\])/.test(p) ? p : '/streak')

export default function Login() {
  const { ready, user, google, refresh, signOut } = useAccount(), router = useRouter()
  const [mode, setMode] = useState<Mode>('in'), [next, setNext] = useState('/streak')
  const [f, setF] = useState({ login: '', name: '', email: '', password: '', code: '' }), [remember, setRemember] = useState(true), [show, setShow] = useState(false)
  const [ticket, setTicket] = useState(''), [local, setLocal] = useState(false), [wait, setWait] = useState(0)
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [msg, setMsg] = useState('')
  useTitle(HEAD[mode])
  useEffect(() => {
    const q = new URLSearchParams(location.search)
    setNext(inside(q.get('next'))); if (q.get('new')) setMode('up')
    if (q.get('second')) setMode('second')
    if (q.get('error')) setErr('Google sign-in did not finish. Try again, or use your email.')
  }, [])
  useEffect(() => { if (!wait) return; const id = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(id) }, [wait])

  const go = (m: Mode) => { setMode(m); setErr(''); setMsg(''); setF((x) => ({ ...x, code: '', password: m === 'reset' ? '' : x.password })) }
  const put = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: k === 'code' && mode !== 'second' ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value })
  const run = async (job: () => Promise<void>) => { setBusy(true); setErr(''); setMsg(''); try { await job() } catch (e) { setErr((e as Error).message) } setBusy(false) }
  /** Signed in, or the phone is asked for next. */
  const inNow = async (r: Record<string, unknown>) => { if (r.second) return go('second'); await refresh(); router.push(next) }
  const sent = (r: Record<string, unknown>, m: Mode) => { setTicket(r.ticket as string); setLocal(!!r.console); setWait(30); go(m) }
  // Until the page is running, a press would submit the form the plain way and lose what was typed.
  const [live, setLive] = useState(false)
  useEffect(() => setLive(true), [])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    void run(async () => {
      if (mode === 'in') await inNow(await post('/auth/login', { login: f.login, password: f.password, remember }))
      if (mode === 'up') sent(await post('/auth/signup', { name: f.name, email: f.email, password: f.password }), 'code')
      if (mode === 'code') await inNow(await post('/auth/verify', { ticket, code: f.code, remember }))
      if (mode === 'forgot') sent(await post('/auth/forgot', { login: f.login }), 'reset')
      if (mode === 'reset') await inNow(await post('/auth/reset', { ticket, code: f.code, password: f.password, remember }))
      if (mode === 'second') await inNow(await post('/auth/second', { code: f.code }))
    })
  }
  const again = () => run(async () => { await post('/auth/resend', { ticket }); setWait(30); setMsg('A new code is on its way. The old one no longer works.') })
  // The start lights fill up as the form does.
  const done = mode === 'code' || mode === 'second' ? f.code.length / 6 : mode === 'reset' ? (f.code.length / 6 + +(f.password.length > 9)) / 2 : mode === 'up' ? (+(f.name.length > 2) + +/@.+\../.test(f.email) + +(f.password.length > 9)) / 3 : mode === 'in' ? (+!!f.login + +!!f.password) / 2 : +!!f.login
  const secret = (label: string, auto: string) => <label className="lfield"><span>{label}</span><div><input type={show ? 'text' : 'password'} required minLength={auto === 'new-password' ? 10 : undefined} maxLength={128} autoComplete={auto} value={f.password} onChange={put('password')} /><button type="button" aria-pressed={show} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></div>{auto === 'new-password' && <small>At least 10 characters. A few random words work well.</small>}</label>
  const keep = <label className="tick"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><i aria-hidden /><span>Remember me<small>{remember ? 'Stay signed in on this device' : 'Sign out when the browser closes'}</small></span></label>
  const code = <label className="lfield codebox"><span>Six-digit code</span><input inputMode="numeric" autoComplete="one-time-code" required pattern="\d{6}" maxLength={6} value={f.code} onChange={put('code')} placeholder="000000" autoFocus /></label>

  return (
    <div className="login">
      <div className="loginart" aria-hidden><img src="/world/night.webp" alt="" /><div className="gantry">{[0, 1, 2, 3, 4].map((k) => <i key={k} className={done * 5 > k + 0.01 ? 'on' : ''}><b /><b /></i>)}</div><p>Lights out<br />and away we go</p></div>
      <div className="loginside">
        {ready && user ? <><h1>{user.name}</h1><p>You are signed in as {user.email}.</p><div className="controls"><Link className="slant" href="/streak">See your streak</Link><Link className="mini" href="/account">Your account</Link><button className="mini" onClick={() => signOut()}>Sign out</button></div></> : <>
          <h1>{HEAD[mode]}</h1>
          {(mode === 'in' || mode === 'up') && <>
            <div className="tabs" role="group" aria-label="Sign in or create an account"><button type="button" aria-pressed={mode === 'in'} onClick={() => go('in')}>Sign in</button><button type="button" aria-pressed={mode === 'up'} onClick={() => go('up')}>Create account</button></div>
            {google ? <a className="gbtn" href={`/api/auth/google?remember=${remember}&next=${encodeURIComponent(next)}`}><G />Continue with Google</a>
              : <button type="button" className="gbtn" disabled><G />{ready ? 'Google sign-in is not set up yet' : 'Continue with Google'}</button>}
            <p className="or"><span>or use your email</span></p>
          </>}
          {mode === 'code' && <p>We sent a code to <b>{f.email}</b>. It works for 10 minutes.</p>}
          {mode === 'forgot' && <p>Enter your username or email and we will send you a code.</p>}
          {mode === 'reset' && <p>If that account exists, a code is on its way to its email address.</p>}
          {mode === 'second' && <p>Enter the code from your authenticator app, or one of your spare codes.</p>}
          {local && (mode === 'code' || mode === 'reset') && <p className="localnote">No email service is set up yet, so the code is printed in the window running the data server.</p>}
          <form method="post" onSubmit={submit}>
            {(mode === 'in' || mode === 'forgot') && <label className="lfield"><span>Username or email</span><input required maxLength={254} autoComplete="username" autoCapitalize="none" spellCheck={false} value={f.login} onChange={put('login')} /></label>}
            {mode === 'up' && <><label className="lfield"><span>Username</span><input required minLength={3} maxLength={20} pattern="[A-Za-z0-9_.\-]+" title="Letters, numbers, dots, dashes and underscores" autoComplete="username" autoCapitalize="none" spellCheck={false} value={f.name} onChange={put('name')} /></label>
              <label className="lfield"><span>Email</span><input type="email" required maxLength={254} autoComplete="email" value={f.email} onChange={put('email')} /></label></>}
            {(mode === 'code' || mode === 'reset') && code}
            {mode === 'second' && <label className="lfield codebox"><span>Code</span><input autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required minLength={6} maxLength={12} value={f.code} onChange={put('code')} placeholder="000000" autoFocus /></label>}
            {mode === 'in' && secret('Password', 'current-password')}{(mode === 'up' || mode === 'reset') && secret(mode === 'up' ? 'Password' : 'New password', 'new-password')}
            {mode !== 'forgot' && mode !== 'second' && <div className="lrow">{keep}{mode === 'in' && <button type="button" className="textbtn" onClick={() => go('forgot')}>Forgot password?</button>}</div>}
            <p className={err ? 'formmsg bad' : 'formmsg'} role={err ? 'alert' : 'status'}>{err || msg}</p>
            <button className="slant big" disabled={busy || !live}>{busy ? 'One moment…' : { in: 'Sign in', up: 'Send me a code', code: 'Confirm and start', forgot: 'Send me a code', reset: 'Save and sign in', second: 'Sign in' }[mode]}</button>
          </form>
          {(mode === 'code' || mode === 'reset') && <div className="lrow"><button type="button" className="textbtn" disabled={busy || wait > 0} onClick={again}>{wait ? `Send another code in ${wait} s` : 'Send another code'}</button><button type="button" className="textbtn" onClick={() => go(mode === 'code' ? 'up' : 'forgot')}>{mode === 'code' ? 'Change my details' : 'Start again'}</button></div>}
          {mode === 'up' && <p className="small">By creating an account you accept the <Link href="/terms">terms</Link> and the <Link href="/privacy">privacy page</Link>.</p>}
          {(mode === 'forgot' || mode === 'second') && <div className="lrow"><button type="button" className="textbtn" onClick={() => go('in')}>Back to sign in</button></div>}
        </>}
      </div>
    </div>
  )
}
