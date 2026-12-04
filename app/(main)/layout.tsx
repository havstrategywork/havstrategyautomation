import "./globals.css";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import NavLink from "@/components/NavLink";
import ThemeToggle, { themeScript } from "@/components/ThemeToggle";
import { Icon } from "@/components/ui";
import { navFor } from "@/lib/nav";
import { BriefChat, MuiProviders } from "@/components/SignedInOnly";
import ThemeSync from "@/components/ThemeSync";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { canView, FORM_EDITOR, hasApiKey, hubRoleOf, isFormAdmin } from "@/lib/roles";

// Self-hosted at build time by next/font (no runtime request to Google, so the CSP stays 'self').
const sans = Geist({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });
const display = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-display", display: "swap" });

export const metadata = { title: "Havstrategy · Outreach", icons: { icon: "/havstrategy-logo.png", shortcut: "/havstrategy-logo.png" } };

export default async function Layout({ children }: { children: React.ReactNode }) {
  const user = await currentUser(); // no session = bare page (the proxy only lets /login through)
  const inTeam = user
    ? user.role === "team" || !!(await (await db()).teams.findOne({ "members.userId": user.id }, { projection: { _id: 1 } }))
    : false;
  return (
    <html lang="en" suppressHydrationWarning className={`${sans.variable} ${mono.variable} ${display.variable}`}>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        {/* Material UI is only used on signed-in pages, so signed-out visitors (sign-in, the public onboarding form) don't download it. */}
        {!user ? <><ThemeSync />{children}</> : (
        <MuiProviders>
          <div className="shell">
            <aside className="side">
              <div className="brand"><div className="logo"><img src="/havstrategy-logo.png" alt="HavStrategy logo" width={34} height={34} /></div><div><b>Havstrategy</b><span>Creator outreach</span></div></div>
              <nav aria-label="Main">
                {navFor((href) => (href === FORM_EDITOR ? isFormAdmin(user) : href === "/my-team" ? inTeam : canView(user.role, href)), hubRoleOf(user.role)).map((g) => (
                  <div key={g.group} className="nav-group">
                    <div className="nav-label">{g.group}</div>
                    {g.items.map(({ href, label, icon }) => <NavLink key={href} href={href}><Icon name={icon} /><span>{label}</span></NavLink>)}
                  </div>
                ))}
              </nav>
              <div className="side-foot">
                <span className="me" aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
                <div className="user"><b>{user.username}</b><small>{user.role}</small></div>
                <ThemeToggle />
                <form method="post" action="/login/logout">
                  <button className="icon-btn" aria-label="Log out" title="Log out"><Icon name="logout" /></button>
                </form>
              </div>
            </aside>
            <main className="main">{children}</main>
            {/* the chat carries the API key, so only roles that may use the outreach API get it */}
            {hasApiKey(user.role) && <BriefChat appUrl={(process.env.APP_URL ?? "").replace(/\/+$/, "")} apiKey={process.env.API_KEY ?? ""} />}
          </div>
        </MuiProviders>
        )}
      </body>
    </html>
  );
}
