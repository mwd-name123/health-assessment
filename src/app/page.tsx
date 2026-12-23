import { AssessmentFlow } from './assessment-flow';

export default function HomePage() {
  return (
    <main>
      <header className="site-header">
        <span className="brand-mark" aria-hidden="true"><span /></span>
        <span>健康测评</span>
      </header>
      <AssessmentFlow />
    </main>
  );
}
