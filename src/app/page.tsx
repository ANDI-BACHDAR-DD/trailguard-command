import Link from "next/link";
import { DemoButton } from "@/components/auth-forms";
import { CourseProfile } from "@/components/course/course-profile";
import { Logo } from "@/components/logo";
import { DEMO_SLUG } from "@/lib/demo/data";
import { previewRace } from "@/lib/demo/preview";

const race = previewRace(7.25);

const facts = [
  { title: "Distance along the trail", body: "A straight line across a crater says nothing about a runner's progress. Each position is matched to the course in PostGIS and read as metres from the start, climbs included." },
  { title: "The way out or the way back", body: "This course passes the same lake camp at km 26 and at km 82. The last known distance decides which visit a new signal belongs to." },
  { title: "Cut-offs that know the slope", body: "Ten kilometres can take one hour down the valley and nearly three up to the summit ridge. Projections add up every 100 m still to go with Tobler's hiking function." },
  { title: "The way through a dead zone", body: "When a runner comes back after half an hour without signal, the missing track is worked out along the trail, slower uphill than down. While they are away, the map shows where they most likely are." },
  { title: "Who gets there first", body: "The unit across the ridge looks close and is not. Rescue teams are compared by walking time over the trail network, and the one that is sent shows its arrival time." },
  { title: "Medical details stay with race control", body: "Families follow a page of their own. It is served by a database role that has no right to blood types, contacts or alerts, so not even a mistake in the code could show them." },
];

export default function LandingPage() {
  return (
    <main>
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Logo />
        <Link href="/login" className="font-semibold underline-offset-4 hover:underline">Log in</Link>
      </header>

      <section className="mx-auto max-w-6xl px-5 pt-10 pb-10 sm:px-8 sm:pt-16">
        <h1 className="max-w-[17ch] text-5xl leading-[1.02] font-black tracking-tight sm:text-7xl">Know how far every runner really is.</h1>
        <p className="mt-6 max-w-[58ch] text-lg text-muted sm:text-xl">TrailGuard is race control for mountain ultras. It turns raw GPS into distance on the actual trail, and shows who will reach the next aid station before it closes.</p>
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3"><DemoButton size="lg" /><Link href={`/live/${DEMO_SLUG}`} className="text-lg font-semibold underline underline-offset-4 hover:decoration-2">See what families see</Link></div>
      </section>

      <section aria-labelledby="race-title" className="bg-paper pt-8 pb-8">
        <CourseProfile {...race} className="h-80 sm:h-[30rem]" />
        <div className="mx-auto mt-6 max-w-6xl px-5 sm:px-8">
          <h2 id="race-title" className="text-xl font-bold">Rinjani SkyUltra 100K, a little over seven hours in</h2>
          <p className="mt-1 max-w-[70ch] text-muted">From Sembalun to the summit ridge at 3,640 m, down to the crater lake and the Torean valley, and back. 6,115 m of climbing on real trails, 25 invented runners.</p>
        </div>
      </section>

      <section aria-labelledby="how-title" className="mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-24">
        <h2 id="how-title" className="text-3xl font-extrabold tracking-tight sm:text-4xl">What race control can rely on</h2>
        <dl className="mt-10 grid gap-x-14 gap-y-9 sm:grid-cols-2">
          {facts.map((f) => (
            <div key={f.title}>
              <dt className="text-xl font-bold">{f.title}</dt>
              <dd className="mt-1.5 max-w-[54ch] text-muted">{f.body}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="border-t">
        <p className="mx-auto max-w-6xl px-5 py-6 text-sm text-muted sm:px-8">
          Built by <a className="underline underline-offset-4" href="https://andi-bachdar-dd.vercel.app">Andi Bachdar DD</a>. The race and its runners are fictional, and the course is a demonstration, not a guide for hiking. Trail data © <a className="underline underline-offset-4" href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, elevation from SRTM.
        </p>
      </footer>
    </main>
  );
}
