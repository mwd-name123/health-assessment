# 健康测评

[![CI](https://github.com/mwd-name123/health-assessment/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mwd-name123/health-assessment/actions/workflows/ci.yml)

评审请参阅[交付说明](docs/评审交付.md)，其中汇总了演示地址、会员会话使用方式、数据库关系、测试和 AI 协作复盘。

项目支持匿名会话、三步草稿保存与恢复。提交后返回免费 BMI，模拟支付后解锁建议摄入量、目标预测日期和体重预测曲线。同一浏览器刷新或重开时，服务端会按数据库里的订阅状态返回已保存结果。

测评界面每页只问一题。点「保存并继续」后保存当前答案，刷新或重开会回到第一道未完成的题。提交前可逐题返回修改，三个健康目标都需要填写目标体重。

## 本地启动

准备 Node.js 20.19+、22.12+ 或 24 LTS，以及 PostgreSQL 数据库。创建 `health_assessment` 和独立的 `health_assessment_test`，将 `.env.example` 复制为 `.env`，填写两个数据库连接串。

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd ci
npm.cmd run db:generate
npm.cmd run db:migrate
npm.cmd run dev
```

打开 [http://localhost:3000](http://localhost:3000)，选择性别和目标并保存。关闭浏览器后，用同一浏览器配置打开同一地址，应显示「已恢复上次进度」。Cookie 有效期为 30 天。清除 Cookie 或换浏览器会开启新会话。HTTPS 部署时建议同时设置 `SESSION_COOKIE_SECURE=true`。

## API

接口使用匿名会话 Cookie。客户端发送测评 ID 和版本，服务端按 Cookie 找到所属用户再访问数据。会话凭证摘要存储在数据库中，凭证通过 `HttpOnly`、`SameSite=Lax` 的持久 Cookie 发送。所有草稿响应禁止缓存。

| 接口 | 行为 |
| --- | --- |
| `POST /api/sessions` | 创建匿名用户、会话和空草稿，返回 `201`。已有有效会话时复用草稿并返回 `200`。 |
| `GET /api/assessments/current` | 返回 `assessment`，包含状态、版本和三步答案。已提交时按订阅状态返回 `result`。未填写的答案为 `null`，无会话时返回 `401`。 |
| `PATCH /api/assessments/:id/steps/profile` | 保存性别和目标，返回更新后的草稿。错误状态包括 `401`、`404`、`409`、`415`、`422`。 |
| `PATCH /api/assessments/:id/steps/body` | 第一步保存后可录入身体数据。首次成功保存推进到 `activity`，乱序保存返回 `409 STEP_OUT_OF_ORDER`。 |
| `PATCH /api/assessments/:id/steps/activity` | 前两步保存后可录入运动频率。首次成功保存将 `currentStep` 推进到 `submit`，`status` 仍为 `draft`。 |
| `PATCH /api/assessments/:id/steps/:step?question=:field` | 保存当前题，例 `PATCH .../steps/body?question=heightCm`，请求体为 `{ "value": 170, "version": 3 }`。保留整步保存接口，可用现有会话恢复已保存草稿。 |
| `POST /api/assessments/:id/submit` | 接收 `{ "version": 3 }`，原子保存唯一计算结果并锁定答案。重放返回已保存结果，字段仍按当前订阅状态裁剪。非法或不完整输入返回 `422`，版本冲突返回 `409`，完成后修改返回 `409 ASSESSMENT_LOCKED`。 |
| `POST /pay` | 模拟开通当前会话的会员，无需请求体，返回 `{ "active": true }`。无会话返回 `401`。重复及并发调用保持同一订阅记录与首次激活时间，无真实扣费。 |

提交、恢复和复用会话返回的 `result` 均遵循相同契约：

```json
{ "bmi": 25.95, "requiresPayment": true }
```

模拟支付后返回：

```json
{
  "bmi": 25.95,
  "requiresPayment": false,
  "suggestedCalories": 1965,
  "targetDate": "2026-07-16",
  "curve": [
    { "date": "2026-07-09", "weightKg": 75 },
    { "date": "2026-07-16", "weightKg": 74.75 }
  ]
}
```

使用同一 Cookie 文件可以重放支付。若要比对结果字段，先用该文件对应的会话完成三步并提交，再运行支付命令。

```powershell
curl.exe -c assessment.cookies -X POST http://localhost:3000/api/sessions
curl.exe -b assessment.cookies -X POST http://localhost:3000/pay
curl.exe -b assessment.cookies http://localhost:3000/api/assessments/current
```

第一步请求示例使用 `Content-Type: application/json`：

```json
{ "gender": "female", "goal": "lose_weight", "version": 0 }
```

`gender` 可取 `female`、`male`，`goal` 可取 `lose_weight`、`gain_weight`、`maintain_weight`。成功时返回 `{ "assessment": { ... } }`，第一次写入将步骤推进至 `body`、版本增至 `1`。数据库以版本为条件执行原子更新。重发刚保存的同一份答案不会重复递增版本。不同答案遇到版本冲突时，重新读取 `/api/assessments/current` 后再决定是否保存。历史草稿里的旧性别选项会提示重新选择。

第二步请求示例：

```json
{ "age": 35, "heightCm": 170.25, "weightKg": 75.5, "targetWeightKg": 68, "version": 1 }
```

当前录入范围为年龄 18–120 岁（整数）、身高 90–243 cm、当前和目标体重 25–300 kg。身高和体重最多两位小数。页面拒绝数字开头多余的零，API 使用 JSON 数字，数据库使用定点小数。这些范围用于演示录入校验。修改目标或当前体重使原目标体重不再符合规则时，问卷会回到目标体重题。

第三步请求示例：

```json
{ "activityLevel": "three_or_four_per_week", "version": 2 }
```

`activityLevel` 允许 `less_than_weekly`（每周不到 1 次）、`one_or_two_per_week`（每周 1–2 次）、`three_or_four_per_week`（每周 3–4 次）、`five_or_more_per_week`（每周 5 次及以上）。

## 计算规则

- BMI 使用体重 kg 除以身高 m 的平方，结果保留两位小数。保存及提交时，当前和目标体重换算出的原始 BMI 都须在 12–60 之间（含边界）。这是本应用的极端输入校验范围。偏瘦、超重等类别在结果页提示。20 岁以下提示按年龄相关的 BMI 百分位解读。[CDC 成人 BMI 分级](https://www.cdc.gov/bmi/adult-calculator/bmi-categories.html) · [CDC 儿童和青少年 BMI 分级](https://www.cdc.gov/bmi/child-teen-calculator/bmi-categories.html)
- 摄入量用简化的 Mifflin–St Jeor 静息能量公式估算。公式中的女性、男性常数分别为 `−161`、`+5`。本项目为四档运动频率依次取 `1.2`、`1.35`、`1.5`、`1.65` 活动系数。减重场景在活动调整后的估算值上减 `250 kcal/天`，结果四舍五入至整数，并以 `1,200 kcal/天` 为演示下限。[Mifflin–St Jeor 原始研究](https://ajcn.nutrition.org/article/S0002-9165%2823%2916698-6/fulltext)
- 增重和减重的预测日期从提交的 UTC 日期起算，按每周 `0.25 kg` 的固定情景估算并向上取整到天。增重的演示摄入量在活动调整后的估算值上加 `300 kcal/天`。减重要求目标低于当前体重，增重要求目标高于当前体重。维持健康体重允许当前体重的 ±5%，含边界，日期为 `null`。[NHS 渐进增重说明](https://www.nhs.uk/live-well/healthy-weight/managing-your-weight/healthy-ways-to-gain-weight/)
- 曲线由服务端按上述日期规则生成，在提交时与结果一起保存。增重和减重曲线包含起点、每周预测点及目标日终点，维持健康体重显示从提交日起的四周水平线。已提交但曲线为空的历史结果在会员首次读取时，由输入快照和已保存的日期补齐。免费响应不包含 `curve` 字段。
- 以上是成人演示估算。活动系数、摄入量下限和固定趋势是本项目的简化假设，无法替代个体评估，尤其在原始研究年龄范围之外、怀孕或哺乳等情形。数据库保存输入快照和算法版本，当前版本为 `estimate-v3`。[NIDDK 体重规划工具及适用范围](https://www.niddk.nih.gov/bwp)

## 测试

GitHub Actions 在每次推送或 PR 更新时运行 `npm test`、`npm run typecheck` 和 `npm run build`。每次运行都会启动独立的 PostgreSQL 服务，测试启动时自动应用迁移。

`npm test` 启动独立的 Next.js 测试进程，应用迁移到 `TEST_DATABASE_URL` 并运行 Playwright。测试会写入测试数据库。

```powershell
npx.cmd playwright install chromium
npm.cmd test
```

也可使用本机 Edge，先设置 `$env:PLAYWRIGHT_CHANNEL = 'msedge'`。本地全量测试使用 Chromium 和独立测试数据库。

### 已覆盖的场景和选取理由

| 层级 | 已覆盖 | 为什么选这些场景 |
| --- | --- | --- |
| 算法与输入单元测试 | 使用提交时的答案结构，逐项验证年龄、身高和当前体重缺失、类型错误、非有限数值、精度错误、越界及上下限有效值。用固定 UTC 日期校验 BMI、摄入量、三类目标、目标日期和曲线，并覆盖不合理的目标体重。 | 先验证哪些输入可以进入算法，再验证计算是否正确。固定输入和时间便于找出单位换算、舍入和日期回归。 |
| API 与数据库集成 | 逐题和分步保存、非法数值及越界输入、乱序、过期版本、并发写入、越权访问、重复提交只落一条结果，以及提交后锁定草稿。 | 这些行为依赖接口校验、会话和数据库约束。用真实 PostgreSQL 能验证写入结果和并发冲突。 |
| 权限与模拟支付 | 在提交、恢复和复用会话的响应中核对免费字段。检查会员完整结果、并发和重复支付、未登录支付，以及其他用户的权限隔离。 | 受保护的数据可能从多个响应泄露，因此直接检查 API 返回内容和数据库里的订阅记录。 |
| Chromium 端到端 | 以手机尺寸逐题填写，检查前导零提示和关闭重开后的续填。从提交进入免费结果，模拟支付后核对完整结果和曲线，刷新后比对原值。 | 验证输入、保存、权限切换和结果恢复能在一次真实浏览器流程中接起来。 |

### 暂未覆盖的场景和原因

| 场景 | 原因 |
| --- | --- |
| 真实支付、退款和第三方支付回调 | `/pay` 是演示接口，项目当前没有接入支付商。测试覆盖了模拟开通和幂等。 |
| Firefox、Safari 和真机浏览器矩阵 | 当前自动化使用 Chromium 和模拟手机视口，先保障核心问卷与支付流程。跨浏览器和真机兼容性尚未逐一验证。 |
| 大规模压测、数据库故障注入 | 当前并发测试针对版本竞争和支付重放。容量上限与故障恢复需要独立环境和负载模型。 |

## 公网验收

演示地址为 [健康测评](https://health-assessment-production.up.railway.app/)。Railway 上的 Web 服务使用同项目 PostgreSQL，在启动 Next.js 前执行迁移。

线上应用使用独立 PostgreSQL。部署时配置 `DATABASE_URL` 和 `SESSION_COOKIE_SECURE=true`，在启动应用前运行 `npm run db:migrate`。应用构建和启动命令分别为 `npm run build` 和 `npm start`。

将 `DEPLOYMENT_BASE_URL` 设为实际 HTTPS 公网地址后运行 `npx playwright test`，只执行浏览器验收。测试使用新配置和虚构答案，走完三步、模拟支付和刷新恢复，并检查曲线保持一致。它会在演示数据库留下该测试会话。

## 数据库关系

```mermaid
erDiagram
    User ||--o{ Session : identifies
    User ||--o| Assessment : owns
    Assessment ||--o| AssessmentResult : produces
    User ||--o| Subscription : has
```
