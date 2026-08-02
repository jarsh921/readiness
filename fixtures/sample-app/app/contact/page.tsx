export default function ContactPage() {
  return (
    <main>
      <h1>Contact</h1>
      {/* Seeded issue: email input has no required/pattern attribute. */}
      <form action="/api/contact" method="post">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" />
        <button type="submit">Send</button>
      </form>
    </main>
  );
}
