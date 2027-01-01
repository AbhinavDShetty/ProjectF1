'use client'
import { PageHead } from '../ui/bits'
import { Link } from '../ui/Link'

const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL
const Write = () => (CONTACT ? <a href={`mailto:${CONTACT}`}>{CONTACT}</a> : <>the people who run this site</>)

export function Privacy() {
  return <><PageHead title="Privacy"><p>What Apex keeps about you, why, and how to get rid of it. You can use almost everything here without an account.</p></PageHead>
    <div className="wrap legal">
      <h2>If you have an account</h2>
      <ul><li><b>Username and email.</b> The email signs you in, sends codes and warns you about changes to your account. It is never shown to others and never used for advertising.</li>
        <li><b>Password.</b> Stored only in a scrambled form that we cannot read. When you choose one, the first five characters of its scrambled form are checked against Have I Been Pwned, a list of leaked passwords. The password itself is never sent.</li>
        <li><b>Google.</b> If you sign in with Google, we receive your name, email and an account number from Google, and use your first name to suggest a username. We do not get your password or access to anything else.</li>
        <li><b>Signed-in devices and activity.</b> The kind of browser and system, such as Chrome on Windows, and the times. Activity is deleted after 90 days.</li>
        <li><b>Game.</b> Your daily answers, streak and podium picks. Your player name and points are public on the Play page.</li></ul>
      <h2>Everyone</h2>
      <ul><li><b>Cookies.</b> One keeps you signed in, and two last up to 10 minutes while you sign in with Google or two steps. There are no advertising or tracking cookies. Guest streaks and settings stay in your own browser.</li>
        <li><b>Network address.</b> Used for a short time in memory to stop attacks. We do not store it with your account. The companies that host the site keep their own short-lived logs.</li>
        <li><b>Pictures</b> of drivers, tracks and news load from Wikimedia, Formula 1 and news sites, which see your network address when they do.</li></ul>
      <h2>Who helps run it</h2>
      <p>Vercel hosts the pages, Render runs the data server, Neon stores the accounts, and Brevo sends the emails. We do not sell or give your data to anyone else.</p>
      <h2>Your choices</h2>
      <p>On <Link href="/account">your account page</Link> you can change your details, download everything we keep, and delete your account, which removes it straight away. Backups are overwritten within 30 days. For anything else, write to <Write />.</p>
    </div></>
}

export function Terms() {
  return <><PageHead title="Terms of use"><p>The short version: enjoy it, be fair, and do not bet on it.</p></PageHead>
    <div className="wrap legal">
      <h2>What this is</h2>
      <p>Apex is an unofficial, free fan project. It is not associated with Formula 1, the FIA or any team. F1, Formula 1 and related marks belong to Formula One Licensing B.V., and team names and liveries to their owners.</p>
      <h2>Predictions and data</h2>
      <p>Predictions come from a statistical model and are often wrong. Timing and results can be late or incorrect. Do not use them for betting or for anything that matters.</p>
      <h2>Your account</h2>
      <ul><li>Use your own email, and keep your password and codes to yourself.</li><li>Do not pretend to be someone else, or pick an offensive name.</li><li>Do not attack the site, flood it with requests, or try to get into other accounts.</li></ul>
      <p>Accounts that break these rules can be removed. You can delete yours at any time.</p>
      <h2>No guarantee</h2>
      <p>The site is offered as it is. It can change, break or close. Questions go to <Write />, and <Link href="/privacy">what we keep about you is on the privacy page</Link>.</p>
    </div></>
}
