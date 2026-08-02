import Link from "next/link";
import ClientWidget from "../components/ClientWidget";

export default function HomePage() {
  return (
    <main>
      <h1>Sample App</h1>
      <nav>
        <Link href="/about">About</Link>
        <Link href="/contact">Contact</Link>
        <Link href="/this-page-does-not-exist">Broken link (seeded)</Link>
      </nav>
      <ClientWidget />
    </main>
  );
}
