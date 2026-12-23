'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { activityOptions, assessmentQuestions, assessmentStepNumbers, bodyFields, firstUnanswered, genderOptions, goalOptions, maintenanceWeightRange, questionSteps } from '@/assessment-contract';
import type { AssessmentProgress, AssessmentQuestion, AssessmentResult } from '@/assessment-contract';
import { WeightForecast } from './weight-forecast';
import { BmiGuidance } from './bmi-guidance';

type AssessmentResponse = { assessment: AssessmentProgress; result?: AssessmentResult };
const choicesByQuestion = { gender: genderOptions, goal: goalOptions, activityLevel: activityOptions } as const;
const questionLabels = {
  gender: '性别', goal: '健康目标', age: '年龄', heightCm: '身高', weightKg: '当前体重',
  targetWeightKg: '目标体重', activityLevel: '运动频率',
} as const;
const assessmentSteps = [
  { key: 'profile', label: '性别与目标' },
  { key: 'body', label: '身体数据' },
  { key: 'activity', label: '运动频率' },
] as const;

function getChoices(question: AssessmentQuestion): Record<string, string> | undefined {
  return Object.hasOwn(choicesByQuestion, question) ? choicesByQuestion[question as keyof typeof choicesByQuestion] : undefined;
}

function getMeasurement(question: AssessmentQuestion) {
  return Object.hasOwn(bodyFields, question) ? bodyFields[question as keyof typeof bodyFields] : undefined;
}

function answerText(assessment: AssessmentProgress, question: AssessmentQuestion) {
  const value = assessment[question];
  const measurement = getMeasurement(question);
  if (value === null) return '';
  if (measurement) return `${value} ${measurement.unit}`;
  return getChoices(question)?.[value] ?? value;
}

export function AssessmentFlow() {
  const [assessment, setAssessment] = useState<AssessmentProgress | null>(null);
  const [result, setResult] = useState<AssessmentResult | null>(null);
  const [questionOverride, setQuestionOverride] = useState<AssessmentQuestion | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();

    async function restore() {
      try {
        const response = await fetch('/api/assessments/current', { signal: controller.signal });
        if (response.status === 401) return;
        if (!response.ok) throw new Error();
        const { assessment: saved, result: savedResult }: AssessmentResponse = await response.json();
        setAssessment(saved);
        setResult(savedResult ?? null);
        setNotice('已恢复上次进度');
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void restore();
    return () => controller.abort();
  }, [loadAttempt]);

  async function start() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/sessions', { method: 'POST' });
      if (!response.ok) throw new Error();
      const { assessment: saved, result: savedResult }: AssessmentResponse = await response.json();
      setAssessment(saved);
      setResult(savedResult ?? null);
    } catch {
      setError('暂时无法开始测评，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>, question: AssessmentQuestion) {
    event.preventDefault();
    if (!assessment || busy) return;
    const rawValue = new FormData(event.currentTarget).get('answer');
    if (typeof rawValue !== 'string' || rawValue === '') return;
    const measurement = getMeasurement(question);
    if (measurement) {
      const validFormat = measurement.step === 1 ? /^(0|[1-9]\d*)$/ : /^(0|[1-9]\d*)(\.\d{1,2})?$/;
      if (!validFormat.test(rawValue)) {
        setNotice('');
        setError(/^0\d/.test(rawValue) ? '数字开头不能有多余的 0。' : '请按题目要求输入数字。');
        return;
      }
    }
    const value = measurement ? Number(rawValue) : rawValue;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/assessments/${assessment.id}/steps/${questionSteps[question]}?question=${question}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value, version: assessment.version }),
      });
      if (response.status === 409) {
        setError('草稿有更新，请刷新页面查看最新进度。');
        return;
      }
      if (response.status === 401) {
        setError('会话已失效，请刷新页面重新开始。');
        return;
      }
      if (response.status === 422) {
        const body: { error: { message: string } } = await response.json();
        setError(body.error.message);
        return;
      }
      if (!response.ok) throw new Error();
      const { assessment: saved }: AssessmentResponse = await response.json();
      setAssessment(saved);
      const savedQuestions = assessmentQuestions();
      const next = savedQuestions[savedQuestions.indexOf(question) + 1];
      setQuestionOverride(assessment.currentStep === 'submit' || saved.currentStep === 'submit' ? null : next ?? null);
      setNotice('已保存');
    } catch {
      setError('保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!assessment || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/assessments/${assessment.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: assessment.version }),
      });
      if (response.status === 401 || response.status === 409 || response.status === 422) {
        const body: { error: { message: string } } = await response.json();
        setError(body.error.message);
        return;
      }
      if (!response.ok) throw new Error();
      const view: AssessmentResponse = await response.json();
      if (!view.result) throw new Error();
      setAssessment(view.assessment);
      setResult(view.result);
    } catch {
      setError('暂时无法提交，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function unlock() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const payment = await fetch('/pay', { method: 'POST' });
      if (payment.status === 401) {
        setError('会话已失效，请刷新页面重新开始。');
        return;
      }
      if (!payment.ok) throw new Error();

      const response = await fetch('/api/assessments/current');
      if (!response.ok) throw new Error();
      const view: AssessmentResponse = await response.json();
      if (!view.result || view.result.requiresPayment) throw new Error();
      setAssessment(view.assessment);
      setResult(view.result);
    } catch {
      setError('暂时无法确认解锁结果，请重试或刷新页面。');
    } finally {
      setBusy(false);
    }
  }

  function edit(question: AssessmentQuestion | null) {
    setNotice('');
    setError('');
    setQuestionOverride(question);
  }

  if (loading) return <section className="card" aria-busy="true"><p role="status">正在读取测评进度…</p></section>;
  if (loadFailed) {
    return (
      <section className="card">
        <p role="alert">暂时无法读取进度。</p>
        <button onClick={() => { setLoadFailed(false); setLoading(true); setLoadAttempt(loadAttempt + 1); }}>
          重新读取
        </button>
      </section>
    );
  }

  if (!assessment) {
    return (
      <section className="welcome">
        <div className="welcome-image">
          <Image src="/assessment-cover.webp" alt="" fill sizes="(max-width: 680px) 100vw, 48vw" />
        </div>
        <div className="welcome-content">
          <h1>从了解<br />自己开始</h1>
          <p>用三个简短步骤了解当前 BMI，并查看与你的目标和活动习惯相应的估算结果。</p>
          <button className="primary-action" disabled={busy} onClick={start}>
            {busy ? '正在创建…' : '开始测评'} <span aria-hidden="true">→</span>
          </button>
          <p className="welcome-note">无需注册。用同一浏览器可继续填写。</p>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      </section>
    );
  }

  if (assessment.status === 'completed') {
    return (
      <section className="card result-card">
        <h1>测评结果</h1>
        {result ? (
          <>
            <dl className="result-metrics">
              <div className="bmi-metric"><dt>BMI</dt><dd>{result.bmi.toFixed(2)}</dd></div>
              {!result.requiresPayment && (
                <>
                  <div><dt>建议摄入量（估算）</dt><dd>{result.suggestedCalories} kcal/天</dd></div>
                  <div><dt>目标预测日期</dt><dd>{result.targetDate ?? '维持体重，无目标日期'}</dd></div>
                </>
              )}
            </dl>
            <BmiGuidance bmi={result.bmi} age={assessment.age} />
            {result.requiresPayment ? (
              <div className="unlock-card">
                <h2>查看完整测评</h2>
                <p>解锁建议摄入量、目标预测日期和体重预测曲线。</p>
                <button disabled={busy} onClick={unlock}>{busy ? '正在解锁…' : '模拟支付并解锁'}</button>
                <p className="unlock-note">演示流程，无真实扣费。</p>
              </div>
            ) : (
              <>
                <WeightForecast curve={result.curve} />
                <p>摄入量、日期和曲线基于简化模型，仅供参考。实际结果会因人而异。</p>
              </>
            )}
            {error && <p className="error" role="alert">{error}</p>}
          </>
        ) : <p role="alert">暂时无法读取已保存的结果，请刷新重试。</p>}
      </section>
    );
  }

  const questions = assessmentQuestions();
  const question = questionOverride ?? firstUnanswered(assessment);
  const index = question ? questions.indexOf(question) : questions.length;
  const visibleStep = question ? questionSteps[question] : 'submit';
  const stepNumber = assessmentStepNumbers[visibleStep];
  const reviewing = assessment.currentStep === 'submit';
  const choices = question ? getChoices(question) : undefined;
  const measurement = question ? getMeasurement(question) : undefined;
  const maintenanceRange = question === 'targetWeightKg' && assessment.goal === 'maintain_weight' && assessment.weightKg !== null
    ? maintenanceWeightRange(assessment.weightKg)
    : null;
  const targetHint = question === 'targetWeightKg' && assessment.weightKg !== null
    ? assessment.goal === 'lose_weight' ? `请输入低于 ${assessment.weightKg} kg 的目标体重。`
      : assessment.goal === 'gain_weight' ? `请输入高于 ${assessment.weightKg} kg 的目标体重。` : null
    : null;

  return (
    <section className="card">
      <ol className="progress" aria-label="测评步骤">
        {assessmentSteps.map(({ key, label }, index) => (
          <li key={key} aria-current={key === visibleStep ? 'step' : undefined}
            className={stepNumber > index + 1 ? 'filled' : undefined}>
            {label}
          </li>
        ))}
      </ol>
      {question ? (
        <>
          <p className="question-position">第 {index + 1} 题，共 {questions.length} 题</p>
          <h1>{questionLabels[question]}</h1>
          <form key={question} onSubmit={(event) => void save(event, question)}>
            <fieldset disabled={busy}>
              {choices && (
                <div className="choices" role="radiogroup" aria-label={questionLabels[question]}>
                  {Object.entries(choices).map(([value, label]) => (
                    <label key={value}>
                      <input type="radio" name="answer" value={value} required
                        defaultChecked={assessment[question] === value} />
                      {label}
                    </label>
                  ))}
                </div>
              )}
              {measurement && (
                <div className="body-field question-measurement">
                  <label htmlFor="measurement">{measurement.label}（{measurement.unit}）</label>
                  <input id="measurement" name="answer" type="text" required
                    inputMode={measurement.step === 1 ? 'numeric' : 'decimal'}
                    aria-describedby="measurement-range" defaultValue={assessment[question] ?? ''} />
                  <small id="measurement-range">
                    {maintenanceRange
                      ? `当前体重的 ±5% 范围为 ${maintenanceRange.min}–${maintenanceRange.max} kg。`
                      : targetHint ?? `${measurement.min}–${measurement.max} ${measurement.unit}`}
                  </small>
                </div>
              )}
            </fieldset>
            <div className="actions">
              {(index > 0 || reviewing) && (
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => edit(reviewing ? null : questions[index - 1])}>
                  {reviewing ? '返回核对' : '上一题'}
                </button>
              )}
              <button disabled={busy}>{busy ? '正在保存…' : '保存并继续'}</button>
            </div>
          </form>
        </>
      ) : (
        <>
          <h1>提交测评</h1>
          <p>请核对答案。提交后将保存本次结果。</p>
          <dl className="answer-summary">
            {questions.map((key) => (
              <div key={key}>
                <dt>{questionLabels[key]}</dt>
                <dd>
                  <span>{answerText(assessment, key)}</span>
                  <button type="button" className="summary-edit" aria-label={`修改${questionLabels[key]}`}
                    disabled={busy} onClick={() => edit(key)}>修改</button>
                </dd>
              </div>
            ))}
          </dl>
          <button disabled={busy} onClick={submit}>{busy ? '正在提交…' : '提交测评'}</button>
        </>
      )}
      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
