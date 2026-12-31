'use client'
import { ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'

export type Option<T> = { value: T; label: string; hint?: string; mark?: ReactNode }

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Themed dropdown. Long lists get a search box. Arrow keys, Home, End, Enter and Escape all work. */
export default function Select<T extends string | number>({ label, value, options, onChange, hideLabel, placeholder = 'Choose' }: {
  label: string; value: T | null; options: Option<T>[]; onChange: (v: T) => void; hideLabel?: boolean; placeholder?: string
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hot, setHot] = useState(0)
  const box = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null), list = useRef<HTMLUListElement>(null), find = useRef<HTMLInputElement>(null)
  const typed = useRef({ s: '', at: 0 })
  const long = options.length > 12
  const shown = useMemo(() => (q ? options.filter((o) => plain(o.label + ' ' + (o.hint ?? '')).includes(plain(q))) : options), [options, q])
  const cur = options.find((o) => o.value === value)

  const show = () => { setQ(''); setHot(Math.max(0, options.findIndex((o) => o.value === value))); setOpen(true) }
  const close = (focus = true) => { setOpen(false); if (focus) btn.current?.focus() }
  const take = (o?: Option<T>) => { if (o) { onChange(o.value); close() } }

  useEffect(() => {
    if (!open) return
    find.current?.focus({ preventScroll: true })
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('pointerdown', out)
    return () => removeEventListener('pointerdown', out)
  }, [open])
  useEffect(() => {
    if (!open) return
    const ul = list.current, li = ul?.children[hot] as HTMLElement | undefined
    if (ul && li) { // scroll the list only, never the page
      if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop
      else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight
    }
  }, [open, hot, shown])

  const key = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show() }
      return
    }
    const last = shown.length - 1
    if (e.key === 'ArrowDown') setHot((h) => Math.min(last, h + 1))
    else if (e.key === 'ArrowUp') setHot((h) => Math.max(0, h - 1))
    else if (e.key === 'Home' && !long) setHot(0)
    else if (e.key === 'End' && !long) setHot(last)
    else if (e.key === 'Enter' || (e.key === ' ' && !long)) take(shown[hot])
    else if (e.key === 'Escape') close()
    else if (e.key === 'Tab') { setOpen(false); return }
    else {
      if (!long && e.key.length === 1) { // jump to a typed name
        const now = Date.now()
        typed.current = { s: now - typed.current.at < 700 ? typed.current.s + e.key : e.key, at: now }
        const i = shown.findIndex((o) => plain(o.label).startsWith(plain(typed.current.s)))
        if (i >= 0) setHot(i)
      }
      return
    }
    e.preventDefault()
  }

  const active = open && shown[hot] ? `${id}-${hot}` : undefined
  return (
    <div className="select" ref={box} onKeyDown={key}>
      <span id={id + 'l'} className={hideLabel ? 'sr' : 'slabel'}>{label}</span>
      <button ref={btn} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={id + 'b'} aria-labelledby={`${id}l ${id}v`}
        aria-activedescendant={long ? undefined : active} className="sbtn" onClick={() => (open ? close() : show())}>
        <span id={id + 'v'}>{cur?.mark}{cur?.label ?? placeholder}</span><i aria-hidden />
      </button>
      {open && (
        <div className="spop" data-lenis-prevent>
          {long && <input ref={find} type="text" value={q} placeholder="Type to search" aria-label={`Search ${label.toLowerCase()}`} aria-controls={id + 'b'} aria-activedescendant={active}
            onChange={(e) => { setQ(e.target.value); setHot(0) }} />}
          <ul ref={list} id={id + 'b'} role="listbox" aria-labelledby={id + 'l'}>
            {shown.map((o, i) => (
              <li key={o.value} id={`${id}-${i}`} role="option" aria-selected={o.value === value} className={i === hot ? 'hot' : ''}
                onPointerMove={() => setHot(i)} onClick={() => take(o)}>
                <span>{o.mark}{o.label}</span>{o.hint && <small>{o.hint}</small>}
              </li>
            ))}
          </ul>
          {!shown.length && <p>Nothing matches “{q}”.</p>}
        </div>
      )}
    </div>
  )
}
