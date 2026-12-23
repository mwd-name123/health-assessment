export function BmiGuidance({ bmi, age }: { bmi: number; age: number | null }) {
  if (age === null || age < 20) {
    return <p>这个 BMI 数值可供参考。20 岁以下需结合年龄与性别对应的 BMI 百分位解读。</p>;
  }

  const category = bmi < 18.5 ? '偏瘦' : bmi < 25 ? '常见健康体重' : bmi < 30 ? '超重' : '肥胖';
  return (
    <p>
      按成人 BMI 筛查标准，当前数值处于{category}区间。
      {bmi < 18.5 || bmi >= 25 ? '如考虑调整体重，可向医护或营养专业人员咨询。' : '可结合日常活动和其他健康指标一起看。'}
    </p>
  );
}
