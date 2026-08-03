export default function AboutPage() {
  return (
    <main>
      <h1>About</h1>
      <p>This is a minimal fixture app used to verify the readiness scanner end to end.</p>
      {/* Seeded issue: no alt attribute — should trip accessibility.axe-violations via axe-core's image-alt rule. */}
      <img src="/team-photo.png" width={200} height={150} />
    </main>
  );
}
