export function SetupProblem({ message }: { message: string }) {
  return (
    <main className="frame">
      <section className="band pad">
        <p className="eyebrow">Setup needed</p>
        <h1 style={{ marginTop: 14 }}>The app cannot start yet</h1>
        <p style={{ marginTop: 14 }}>Fix the problem below, then redeploy or restart the app and reload this page.</p>
        <pre className="setup-problem">{message}</pre>
      </section>
    </main>
  );
}
