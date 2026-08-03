import { useState } from "react";

export default function App() {
  const [email, setEmail] = useState("");
  const [subscribed, setSubscribed] = useState(false);

  // Seeded issue: defined but never wired up — the button below has its
  // own inline no-op handler instead of calling this. Clicking it does
  // nothing: no error, no visible change, no network call. Exactly the
  // kind of "looks fine, does nothing" bug a static scan can't catch but
  // a real click can.
  function handleSubscribe() {
    setSubscribed(true);
  }
  void handleSubscribe;

  return (
    <main style={{ fontFamily: "sans-serif", maxWidth: 480, margin: "4rem auto", padding: "0 1rem" }}>
      <h1>Sample Vite App</h1>
      <p>A minimal fixture for exercising the generalized Node/Vite path of --agent-test.</p>

      <section style={{ marginTop: "2rem" }}>
        <h2>Newsletter signup</h2>
        <input
          type="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          style={{ padding: "0.5rem", marginRight: "0.5rem" }}
        />
        <button onClick={() => {}}>Subscribe</button>
        {subscribed && <p>Thanks for subscribing!</p>}
      </section>
    </main>
  );
}
