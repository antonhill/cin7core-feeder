export function Notice({ title, body }: { title: string; body: string }) {
  return (
    <main style={{ maxWidth: 560, margin: "15vh auto", padding: "0 24px" }}>
      <h1 style={{ fontSize: 20, fontWeight: 600 }}>{title}</h1>
      <p style={{ color: "#4B5563", lineHeight: 1.5 }}>{body}</p>
    </main>
  );
}
