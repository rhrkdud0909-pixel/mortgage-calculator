import React, { useState, useEffect, useCallback } from "react";

// ─── 현행 규제 상수 (2025년 10월 15일 대책 기준) ───────────────────────────
const REGULATIONS = {
  // LTV 한도 (주택수 × 지역 × 차주유형)
  LTV: {
    regulated: {         // 규제지역 (서울 전역 25개구 + 경기 12곳)
      none: {            // 무주택자
        general:    0.40,
        firstHome:  0.70,
        realNeeds:  0.60,
      },
      one: {             // 1주택자 (6개월 내 처분 조건)
        general:    0.40,
        firstHome:  0.70,
        realNeeds:  0.60,
      },
      multi: {           // 2주택 이상 → 주택구입 대출 불가
        general:    0,
        firstHome:  0,
        realNeeds:  0,
      },
    },
    unregulated: {       // 비규제지역
      none: {
        general:    0.70,
        firstHome:  0.80,
        realNeeds:  0.70,
      },
      one: {
        general:    0.70,
        firstHome:  0.80,
        realNeeds:  0.70,
      },
      multi: {
        general:    0.60,
        firstHome:  0.60,
        realNeeds:  0.60,
      },
    },
  },
  // 주택 시가별 최대 한도 (수도권·규제지역 적용)
  MAX_LOAN_BY_PRICE: [
    { upTo: 15_0000,  max: 6_0000 },  // 15억 이하 → 6억
    { upTo: 25_0000,  max: 4_0000 },  // 25억 이하 → 4억
    { upTo: Infinity, max: 2_0000 },  // 25억 초과 → 2억
  ],
  // DSR 한도
  DSR: {
    bank:     0.40,   // 1금융권
    nonBank:  0.50,   // 2금융권
  },
  // 스트레스 DSR 가산금리 (10.15 대책 이후)
  STRESS_RATE: {
    regulatedOrMetro: 0.03,   // 수도권·규제지역 3.0%
    local:            0.0075, // 지방 0.75% (2025년 말까지 유예)
  },
  // 스트레스 금리 적용비율 (금리유형별)
  STRESS_APPLY: {
    variable: 1.00,   // 변동형 100%
    mixed:    0.80,   // 혼합형 80%
    periodic: 0.40,   // 주기형 40%
    fixed:    0.00,   // 순수고정 0%
  },
  // DTI
  DTI: {
    speculative:  0.40,  // 투기·투기과열지구
    adjusted:     0.50,  // 조정대상지역
    normal:       0.60,  // 비규제
    firstHome:    0.60,  // 생애최초 (지역 무관)
    realNeeds:    0.60,  // 서민실수요자
  },
  MAX_TERM: 30,
};

// ─── 유틸 함수 ────────────────────────────────────────────────────────────────
const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
// n: 만원 단위 숫자 → "X억 Y만원" 형식으로 변환
const fmtM = (n) => {
  const rounded = Math.round(n); // 만원 단위 정수
  const uk = Math.floor(rounded / 10000); // 억
  const man = rounded % 10000;            // 나머지 만원
  if (uk === 0) return `${fmt(man)}만원`;
  if (man === 0) return `${fmt(uk)}억`;
  return `${fmt(uk)}억 ${fmt(man)}만원`;
};

// 원리금균등 월상환액 (원)
function calcEMI(principal, annualRate, months) {
  if (principal <= 0 || months <= 0) return 0;
  if (annualRate === 0) return principal / months;
  const r = annualRate / 12;
  return principal * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1);
}

// 원금균등: 특정 월의 납입액 반환 (monthIdx: 1-based)
function calcEPMonthly(principal, annualRate, totalMonths, monthIdx) {
  if (principal <= 0 || totalMonths <= 0) return 0;
  const monthlyPrincipal = principal / totalMonths;
  const remainingPrincipal = principal - monthlyPrincipal * (monthIdx - 1);
  const interest = remainingPrincipal * (annualRate / 12);
  return monthlyPrincipal + interest;
}

// 원금균등: n년차 연간 원리금 합계 (원)
function calcEPAnnual(principal, annualRate, totalMonths, yearIdx) {
  let total = 0;
  const startM = (yearIdx - 1) * 12 + 1;
  const endM = Math.min(yearIdx * 12, totalMonths);
  for (let m = startM; m <= endM; m++) {
    total += calcEPMonthly(principal, annualRate, totalMonths, m);
  }
  return total;
}

// DSR 기반 최대 대출 원금 역산 (만원 단위 반환)
function calcMaxLoanByDSR(annualIncomeMan, existingAnnualMan, dsr, annualRate, months, repayType) {
  const maxAnnualMan = annualIncomeMan * dsr - existingAnnualMan;
  if (maxAnnualMan <= 0) return 0;
  if (repayType === "emi") {
    if (annualRate === 0) return maxAnnualMan * months / 12;
    const r = annualRate / 12;
    const factor = r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1) * 12;
    return maxAnnualMan / factor;
  } else {
    // 원금균등: 금감원 DSR 산정 기준
    // 연간원리금 = P*(1/N년 + 연금리)
    // = P/months*12 + P*annualRate
    // 이 공식은 전체 기간 평균에 가까우며 EMI보다 한도가 크게 나옴 (실무 기준)
    const N_years = months / 12;
    const factor = 1 / N_years + annualRate;
    if (factor <= 0) return 0;
    return maxAnnualMan / factor;
  }
}

// ─── 컴포넌트 ─────────────────────────────────────────────────────────────────
export default function MortgageCalculator() {
  // 입력 상태
  const [region, setRegion] = useState("regulated");          // regulated | unregulated
  const [isMetro, setIsMetro] = useState(true);               // 수도권 여부 (스트레스DSR용)
  const [ownership, setOwnership] = useState("none");          // none | one | multi
  const [buyerType, setBuyerType] = useState("general");       // general | firstHome | realNeeds
  const [repayType, setRepayType] = useState("emi");           // emi | equalPrincipal
  const [rateType, setRateType] = useState("variable");        // variable | mixed | periodic | fixed
  const [loanTerm, setLoanTerm] = useState(30);
  const [propertyPrice, setPropertyPrice] = useState(80000);  // 만원 단위
  const [loanAmount, setLoanAmount] = useState(0);            // 만원
  const [equity, setEquity] = useState(0);                    // 만원
  const [annualIncome, setAnnualIncome] = useState(8000);     // 만원
  const [existingLoan, setExistingLoan] = useState(0);           // 백만원 (슬라이더)
  const [existingLoanType, setExistingLoanType] = useState("mortgage"); // mortgage | overdraft | credit
  const [existingLoanRate, setExistingLoanRate] = useState(4.5);  // 기존 대출 금리 %
  const [existingLoanTerm, setExistingLoanTerm] = useState(20);   // 기존 대출 잔여 기간 (년) — 마이너스통장 제외
  const [interestRate, setInterestRate] = useState(3.8);       // %
  const [activeTab, setActiveTab] = useState("input");

  // 규제 계산
  // 수도권(isMetro) 또는 규제지역에서 다주택자는 주택구입 주담대 불가 (6.27 대책)
  const isMultiBlocked = ownership === "multi" && (region === "regulated" || isMetro);
  const baseLtvRate = isMultiBlocked ? 0 : (REGULATIONS.LTV[region]?.[ownership]?.[buyerType] ?? 0);
  // 6.27 대책: 수도권(비규제 포함) 생애최초 LTV 80→70% 하향
  // 지방 비규제 생애최초만 80% 유지
  const ltvRate = (region === "unregulated" && buyerType === "firstHome" && isMetro)
    ? Math.min(baseLtvRate, 0.70)
    : baseLtvRate;
  
  // 스트레스 금리 (10.15 대책 기준)
  // 수도권·규제지역: +3.0%, 지방(비수도권·비규제): +0.75%
  const baseStress = (region === "regulated" || isMetro)
    ? REGULATIONS.STRESS_RATE.regulatedOrMetro  // 3.0%
    : REGULATIONS.STRESS_RATE.local;            // 0.75%
  const stressApply = REGULATIONS.STRESS_APPLY[rateType];
  const stressAdded = baseStress * stressApply;
  const dsr_rate = interestRate / 100 + stressAdded;  // 스트레스 DSR용 금리
  const actual_rate = interestRate / 100;              // 실제 상환 계산용

  // 기존 대출 연간 상환액 (DSR 산정 기준) — 유형별로 다름
  // existingLoan 단위: 만원 → *10000 = 원
  const existingLoanWonRaw = existingLoan * 10000; // 원 (예: 9000만원 → 90,000,000원)
  const existingAnnual = (() => {
    if (existingLoan <= 0) return 0;
    const r = existingLoanRate / 100;
    if (existingLoanType === "overdraft") {
      // 마이너스통장(한도대출): 금융위 DSR 규정 — 잔액을 10년 원리금균등 분할상환으로 환산
      return calcEMI(existingLoanWonRaw, r, 120) * 12 / 10000;
    } else if (existingLoanType === "credit") {
      // 신용대출: 잔액을 7년 원리금균등으로 환산 (DSR 규정)
      return calcEMI(existingLoanWonRaw, r, 84) * 12 / 10000;
    } else {
      // 주담대·기타: 실제 잔여기간 원리금균등
      return calcEMI(existingLoanWonRaw, r, existingLoanTerm * 12) * 12 / 10000;
    }
  })();

  // LTV 최대 대출
  const ltvMax = Math.floor(propertyPrice * ltvRate / 100) * 100;

  // 주택가격별 절대 한도 (수도권·규제지역)
  let absoluteMax = Infinity;
  if (region === "regulated" || isMetro) {
    const priceRule = REGULATIONS.MAX_LOAN_BY_PRICE.find(r => propertyPrice <= r.upTo);
    if (priceRule) absoluteMax = priceRule.max;
  }

  // DSR 최대 대출 (스트레스 금리 적용)
  const dsrMaxLoan = calcMaxLoanByDSR(
    annualIncome,
    existingAnnual,
    REGULATIONS.DSR.bank,
    dsr_rate,
    loanTerm * 12,
    repayType
  );

  // 최종 가능 대출액
  const rawMax = Math.min(ltvMax, absoluteMax, dsrMaxLoan);
  const maxLoan = Math.max(0, Math.floor(rawMax / 100) * 100);

  // 핸들러: 매매가 변경 → 새 maxLoan 즉시 계산해서 loanAmount clamp, 에쿼티 재계산
  const handlePriceChange = (val) => {
    const newLtvMax = Math.floor(val * ltvRate / 100) * 100;
    // 매매가 바뀌면 대출금은 새 LTV 한도 내로만 제한
    const newLoan = Math.min(loanAmount, newLtvMax);
    setPropertyPrice(val);
    setLoanAmount(newLoan);
    setEquity(Math.max(0, val - newLoan));
  };
  // 핸들러: 대출 변경 → 에쿼티 재계산 (DSR 초과 허용, LTV까지만 제한)
  const handleLoanChange = (val) => {
    const clamped = Math.min(Math.max(0, val), ltvMax);
    setLoanAmount(clamped);
    setEquity(Math.max(0, propertyPrice - clamped));
  };
  // 핸들러: 에쿼티 변경 → 대출 재계산
  const handleEquityChange = (val) => {
    const clampedEquity = Math.min(Math.max(0, val), propertyPrice);
    setEquity(clampedEquity);
    setLoanAmount(Math.min(Math.max(0, propertyPrice - clampedEquity), ltvMax));
  };
  const loanWon = loanAmount * 10000; // 원 단위
  const totalMonths = loanTerm * 12;

  // 실제 월상환액 (1개월차 기준 — 원금균등은 첫달이 최대)
  const monthlyPayment = repayType === "emi"
    ? calcEMI(loanWon, actual_rate, totalMonths)
    : calcEPMonthly(loanWon, actual_rate, totalMonths, 1);

  // DSR용 연간 원리금
  // 원금균등: 금감원 기준 P*(1/N년 + 연금리) — 전기간 평균에 가까운 실무 기준
  const epAnnualDSR = (loanWon / (totalMonths / 12) + loanWon * actual_rate) / 10000; // 만원
  const epStressAnnualDSR = (loanWon / (totalMonths / 12) + loanWon * dsr_rate) / 10000;

  // DSR용 연간 원리금
  const annualRepayment = repayType === "emi"
    ? calcEMI(loanWon, actual_rate, totalMonths) * 12
    : epAnnualDSR * 10000; // 원으로 변환 (actualDSR 계산 통일성)

  // 스트레스 DSR용 연간 원리금
  const stressAnnualRepayment = repayType === "emi"
    ? calcEMI(loanWon, dsr_rate, totalMonths) * 12
    : epStressAnnualDSR * 10000;

  const actualDSR = annualIncome > 0
    ? ((annualRepayment / 10000 + existingAnnual) / annualIncome * 100)
    : 0;
  
  const stressDSR = annualIncome > 0
    ? ((stressAnnualRepayment / 10000 + existingAnnual) / annualIncome * 100)
    : 0;

  const isLoanExceedsMax = loanAmount > maxLoan;
  const ltvActual = propertyPrice > 0 ? (loanAmount / propertyPrice * 100) : 0;

  // 총 이자 계산
  const totalInterest = (() => {
    if (loanWon <= 0) return 0;
    if (repayType === "emi") {
      return calcEMI(loanWon, actual_rate, totalMonths) * totalMonths - loanWon;
    } else {
      // 원금균등: Σ이자 = 전 기간 각 달 이자 합산
      const mp = loanWon / totalMonths;
      let total = 0;
      for (let m = 1; m <= totalMonths; m++) {
        total += (loanWon - mp * (m - 1)) * actual_rate / 12;
      }
      return total;
    }
  })();
  const ltv40 = Math.floor(propertyPrice * 0.40 / 100) * 100;
  const ltv70 = Math.floor(propertyPrice * 0.70 / 100) * 100;

  return (
    <div style={{
      minHeight: "100vh",
      background: "#0a0e1a",
      fontFamily: "'Pretendard', 'Apple SD Gothic Neo', sans-serif",
      color: "#e8eaf0",
      padding: "0",
    }}>
      {/* Header */}
      <div style={{
        background: "linear-gradient(135deg, #0f1729 0%, #1a2442 100%)",
        borderBottom: "1px solid rgba(99,179,237,0.15)",
        padding: "24px 32px 0",
        position: "sticky",
        top: 0,
        zIndex: 10,
      }}>
        <div style={{ maxWidth: 900, margin: "0 auto" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 4 }}>
            <div style={{
              width: 36, height: 36, borderRadius: 10,
              background: "linear-gradient(135deg, #3b82f6, #06b6d4)",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 18,
            }}>🏠</div>
            <div>
              <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.5px" }}>
                주택담보대출 계산기
              </div>
              <div style={{ fontSize: 11, color: "#64748b", marginTop: 1 }}>
                2025.10.15 대책 기준 · 스트레스DSR 3단계 반영
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 0, marginTop: 20 }}>
            {[["input", "대출 조건"], ["result", "상환 분석"]].map(([key, label]) => (
              <button key={key} onClick={() => setActiveTab(key)} style={{
                padding: "10px 24px",
                background: "none",
                border: "none",
                borderBottom: activeTab === key ? "2px solid #3b82f6" : "2px solid transparent",
                color: activeTab === key ? "#60a5fa" : "#64748b",
                fontWeight: activeTab === key ? 700 : 400,
                fontSize: 14,
                cursor: "pointer",
                transition: "all 0.2s",
              }}>{label}</button>
            ))}
          </div>
        </div>
      </div>

      <div style={{ maxWidth: 900, margin: "0 auto", padding: "28px 24px" }}>
        {activeTab === "input" ? (
          <div style={{ display: "grid", gap: 16 }}>
            {/* 규제 조건 */}
            <Section title="📍 규제 조건">
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Select
                  label="지역 구분"
                  value={region}
                  onChange={setRegion}
                  options={[
                    ["regulated", "규제지역 (서울 전역·경기 12곳)"],
                    ["unregulated", "비규제지역"],
                  ]}
                />
                <Select
                  label="수도권 여부 (스트레스DSR)"
                  value={isMetro ? "yes" : "no"}
                  onChange={(v) => setIsMetro(v === "yes")}
                  options={[["yes", "수도권 (서울·경기·인천)"], ["no", "지방 (비수도권)"]]}
                />
                <Select
                  label="보유 주택수"
                  value={ownership}
                  onChange={(v) => {
                    setOwnership(v);
                    if (v === "multi") setBuyerType("general"); // 다주택자는 생애최초/실수요자 불가
                  }}
                  options={[
                    ["none", "무주택자"],
                    ["one", "1주택자 (6개월 내 처분 조건)"],
                    ["multi", "2주택 이상"],
                  ]}
                />
                <Select
                  label="차주 유형"
                  value={buyerType}
                  onChange={setBuyerType}
                  options={ownership === "multi"
                    ? [["general", "일반 (다주택자는 생애최초·실수요자 해당 없음)"]]
                    : [
                        ["general", "일반"],
                        ["firstHome", "생애최초"],
                        ["realNeeds", "서민·실수요자"],
                      ]
                  }
                />
              </div>
              {ownership === "multi" && (region === "regulated" || isMetro) && (
                <Alert type="error">⛔ 수도권·규제지역에서 2주택 이상 보유자는 추가 주택 구입 목적 주담대가 불가합니다. (6.27 대책, LTV=0%)</Alert>
              )}
              {ownership === "multi" && region === "unregulated" && !isMetro && (
                <Alert>⚠️ 지방 비규제지역 다주택자는 LTV 60% 이내에서 대출 가능하나, 은행별 심사 기준이 다를 수 있습니다.</Alert>
              )}
            </Section>

            {/* 대출 조건 */}
            <Section title="💰 대출 조건">
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Select
                  label="상환 방식"
                  value={repayType}
                  onChange={setRepayType}
                  options={[
                    ["emi", "원리금균등분할상환"],
                    ["equalPrincipal", "원금균등분할상환"],
                  ]}
                />
                <Select
                  label="금리 유형"
                  value={rateType}
                  onChange={setRateType}
                  options={[
                    ["variable", "변동형 (스트레스 100%)"],
                    ["mixed", "혼합형 (스트레스 80%)"],
                    ["periodic", "주기형 (스트레스 40%)"],
                    ["fixed", "순수고정형 (스트레스 0%)"],
                  ]}
                />
              </div>
              {repayType === "equalPrincipal" && (
                <div style={{
                  background: "rgba(99,179,237,0.08)", border: "1px solid rgba(99,179,237,0.2)",
                  borderRadius: 8, padding: "8px 12px", fontSize: 12, color: "#93c5fd", marginTop: 8,
                }}>
                  💡 원금균등은 초기 납입액이 크기 때문에 금감원 DSR 산정 기준(원금/만기 + 원금×금리)상 원리금균등보다 대출 한도가 작게 산출됩니다. 단, 총 이자 부담은 원금균등이 더 적습니다.
                </div>
              )}
              <RangeInput
                label="대출 금리"
                value={interestRate}
                onChange={setInterestRate}
                min={1} max={10} step={0.1}
                format={(v) => `${v.toFixed(1)}%`}
                subtext={`DSR 산정 금리: ${(dsr_rate * 100).toFixed(2)}% (실제 ${interestRate.toFixed(1)}% + 스트레스 ${(stressAdded * 100).toFixed(2)}%)`}
              />
              <RangeInput
                label="대출 기간"
                value={loanTerm}
                onChange={setLoanTerm}
                min={5} max={30} step={1}
                format={(v) => `${v}년`}
                subtext="최대 30년 (2025년 규제 기준)"
              />
            </Section>

            {/* 소득 및 기존 대출 */}
            <Section title="📊 소득 & 기존 대출 (DSR 연동)">
              <RangeInput
                label="연간 소득"
                value={annualIncome}
                onChange={setAnnualIncome}
                min={2000} max={50000} step={500}
                format={(v) => `${(v / 10000).toFixed(1) === "0.0" ? "" : (v / 10000).toFixed(1) + "억 "}${v % 10000 > 0 ? (v % 10000).toLocaleString() + "만원" : "원"}`}
                subtext={`DSR 40% 기준 연간 최대 상환 가능액: ${fmt(annualIncome * 0.4 / 10)}천만원`}
              />
              <RangeInput
                label="기존 대출 잔액"
                value={existingLoan}
                onChange={setExistingLoan}
                min={0} max={200000} step={100}
                format={(v) => v === 0 ? "없음" : fmtM(v) + "원"}
                unit="만원"
                subtext={existingLoan > 0 ? `연간 원리금: ${fmt(Math.round(existingAnnual))}만원` : "기존 대출 없음"}
              />
              {existingLoan > 0 && (
                <>
                  <Select
                    label="기존 대출 유형"
                    value={existingLoanType}
                    onChange={(v) => {
                      setExistingLoanType(v);
                      // 유형별 현실적인 금리 기본값으로 자동 설정
                      if (v === "overdraft") setExistingLoanRate(5.5);
                      else if (v === "credit") setExistingLoanRate(5.0);
                      else setExistingLoanRate(4.5);
                    }}
                    options={[
                      ["mortgage", "주담대 / 기타 분할상환 대출"],
                      ["overdraft", "마이너스통장 (한도대출)"],
                      ["credit", "신용대출"],
                    ]}
                  />
                  <RangeInput
                    label="기존 대출 금리"
                    value={existingLoanRate}
                    onChange={setExistingLoanRate}
                    min={1} max={12} step={0.1}
                    format={(v) => `${v.toFixed(1)}%`}
                    subtext={
                      existingLoanType === "overdraft"
                        ? `DSR 산정: 10년 균등분할 환산 → 연 ${fmt(Math.round(calcEMI(existingLoanWonRaw, existingLoanRate / 100, 120) * 12 / 10000))}만원`
                        : existingLoanType === "credit"
                        ? `DSR 산정: 7년 균등분할 가정 → 연 ${fmt(Math.round(calcEMI(existingLoanWonRaw, existingLoanRate / 100, 84) * 12 / 10000))}만원`
                        : `월 납입액: ${fmt(Math.round(calcEMI(existingLoanWonRaw, existingLoanRate / 100, existingLoanTerm * 12) / 1000))}천원`
                    }
                    accent="#f59e0b"
                  />
                  {existingLoanType === "mortgage" && (
                    <RangeInput
                      label="기존 대출 잔여 기간"
                      value={existingLoanTerm}
                      onChange={setExistingLoanTerm}
                      min={1} max={30} step={1}
                      format={(v) => `${v}년`}
                      subtext={`연간 원리금 합계: ${fmt(Math.round(existingAnnual))}만원 (DSR에 반영)`}
                      accent="#f59e0b"
                    />
                  )}
                  {(existingLoanType === "overdraft" || existingLoanType === "credit") && (
                    <div style={{
                      background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.25)",
                      borderRadius: 8, padding: "10px 14px", fontSize: 12, color: "#fcd34d", lineHeight: 1.6,
                    }}>
                      {existingLoanType === "overdraft"
                        ? "⚠️ 마이너스통장은 실제 이자만 납부하지만, DSR 심사 시 잔액을 10년 원리금균등 분할상환으로 환산해 적용합니다. (금융위원회 DSR 산정 기준)"
                        : "⚠️ 신용대출은 DSR 심사 시 잔액을 7년 원리금균등 분할상환으로 환산해 적용합니다. (금융위원회 DSR 산정 기준)"}
                    </div>
                  )}
                </>
              )}
              {/* DSR 여력 바 */}
              <div style={{ marginTop: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6, fontSize: 12, color: "#94a3b8" }}>
                  <span>DSR 여력</span>
                  <span>기존대출 {(existingAnnual / annualIncome * 100).toFixed(1)}% + 신규 가능 {(Math.max(0, 40 - existingAnnual / annualIncome * 100)).toFixed(1)}%</span>
                </div>
                <div style={{ height: 8, borderRadius: 4, background: "#1e293b", overflow: "hidden", display: "flex" }}>
                  <div style={{ width: `${Math.min(100, existingAnnual / annualIncome * 100)}%`, background: "#ef4444", transition: "width 0.3s" }} />
                  <div style={{ width: `${Math.min(Math.max(0, 40 - existingAnnual / annualIncome * 100), 40)}%`, background: "#3b82f6", transition: "width 0.3s" }} />
                </div>
                <div style={{ display: "flex", gap: 16, marginTop: 4, fontSize: 11, color: "#64748b" }}>
                  <span style={{ color: "#ef4444" }}>■ 기존대출</span>
                  <span style={{ color: "#3b82f6" }}>■ 신규 가능</span>
                  <span>■ 여유</span>
                </div>
              </div>
            </Section>

            {/* 매매가 & 대출금액 연동 */}
            <Section title="🏡 매매가 · 대출금액 · 에쿼티 연동">
              {/* 한도 요약 뱃지 */}
              {(() => {
                // 어느 한도가 병목(최솟값)인지 판별
                const limits = [
                  { key: "ltv", val: ltvMax },
                  { key: "abs", val: absoluteMax === Infinity ? Infinity : absoluteMax },
                  { key: "dsr", val: dsrMaxLoan },
                ];
                const bottleneckVal = Math.min(...limits.map(l => l.val));
                const bottleneck = limits.find(l => l.val === bottleneckVal)?.key;
                const bottleneckLabel = { ltv: "LTV", abs: "절대", dsr: "DSR" }[bottleneck];

                return (
                  <>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                      <Badge color="#1e40af" label="LTV 한도"
                        value={`${fmtM(ltvMax)}원 (${(ltvRate * 100).toFixed(0)}%)`}
                        bottleneck={bottleneck === "ltv"} />
                      {absoluteMax !== Infinity && (
                        <Badge color="#7c3aed" label="절대 한도"
                          value={`${fmtM(absoluteMax)}원`}
                          bottleneck={bottleneck === "abs"} />
                      )}
                      <Badge color="#065f46" label="DSR 한도"
                        value={`${fmtM(dsrMaxLoan)}원`}
                        bottleneck={bottleneck === "dsr"} />
                      <Badge color={maxLoan > 0 ? "#1e3a5f" : "#7f1d1d"} label="최종 대출 한도"
                        value={`${fmtM(maxLoan)}원`} highlight />
                    </div>
                    <div style={{
                      fontSize: 12, color: "#f87171", marginBottom: 12,
                      display: "flex", alignItems: "center", gap: 6,
                    }}>
                      ⚡ <strong>{bottleneckLabel} 한도</strong>가 대출 가능액을 제한하고 있습니다
                      {bottleneck === "dsr" && (
                        <span style={{ color: "#64748b" }}>
                          — 소득을 늘리거나 기존대출을 줄이면 한도가 늘어납니다
                        </span>
                      )}
                      {bottleneck === "ltv" && (
                        <span style={{ color: "#64748b" }}>
                          — 매매가 대비 LTV {(ltvRate * 100).toFixed(0)}% 한도 적용 중
                        </span>
                      )}
                      {bottleneck === "abs" && (
                        <span style={{ color: "#64748b" }}>
                          — 주택 시가 구간별 절대 한도 적용 중
                        </span>
                      )}
                    </div>
                  </>
                );
              })()}

              <RangeInput
                label="매매 가격"
                value={propertyPrice}
                onChange={handlePriceChange}
                min={5000} max={300000} step={100}
                format={(v) => fmtM(v) + "원"}
                subtext={`LTV 40%: ${fmtM(ltv40)}원 / LTV 70%: ${fmtM(ltv70)}원`}
              />
              <LoanRangeInput
                label="대출 금액"
                value={loanAmount}
                onChange={handleLoanChange}
                ltvMax={ltvMax}
                dsrMax={maxLoan}
                format={(v) => v === 0 ? "0원" : fmtM(v) + "원"}
                subtext={`실제 LTV: ${ltvActual.toFixed(1)}% / LTV 한도: ${(ltvRate * 100).toFixed(0)}%`}
              />
              <RangeInput
                label="자기자본 (에쿼티)"
                value={equity}
                onChange={handleEquityChange}
                min={0} max={propertyPrice} step={100}
                format={(v) => v === 0 ? "0원" : fmtM(v) + "원"}
                subtext={`매매가의 ${propertyPrice > 0 ? (equity / propertyPrice * 100).toFixed(1) : 0}%`}
                accent="#10b981"
              />

              {/* 구성 비율 바 */}
              <div style={{ marginTop: 4 }}>
                <div style={{ height: 12, borderRadius: 6, background: "#1e293b", overflow: "hidden", display: "flex" }}>
                  <div style={{
                    width: `${propertyPrice > 0 ? Math.min(100, loanAmount / propertyPrice * 100) : 0}%`,
                    background: "linear-gradient(90deg, #3b82f6, #2563eb)",
                    transition: "width 0.3s",
                  }} />
                  <div style={{
                    width: `${propertyPrice > 0 ? Math.min(100, equity / propertyPrice * 100) : 0}%`,
                    background: "linear-gradient(90deg, #10b981, #059669)",
                    transition: "width 0.3s",
                  }} />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, fontSize: 11, color: "#64748b" }}>
                  <span style={{ color: "#60a5fa" }}>■ 대출 {ltvActual.toFixed(1)}%</span>
                  <span style={{ color: "#34d399" }}>■ 자기자본 {propertyPrice > 0 ? (equity / propertyPrice * 100).toFixed(1) : 0}%</span>
                </div>
              </div>
            </Section>

            <button onClick={() => setActiveTab("result")} style={{
              width: "100%",
              padding: "16px",
              background: "linear-gradient(135deg, #3b82f6, #06b6d4)",
              border: "none",
              borderRadius: 12,
              color: "white",
              fontSize: 16,
              fontWeight: 700,
              cursor: "pointer",
              letterSpacing: "-0.3px",
            }}>
              상환 분석 보기 →
            </button>
          </div>
        ) : (
          /* 결과 탭 */
          <div style={{ display: "grid", gap: 16 }}>
            <button onClick={() => setActiveTab("input")} style={{
              background: "rgba(99,179,237,0.1)",
              border: "1px solid rgba(99,179,237,0.2)",
              borderRadius: 8,
              color: "#60a5fa",
              padding: "8px 16px",
              cursor: "pointer",
              fontSize: 13,
              width: "fit-content",
            }}>← 조건 수정</button>

            {/* 핵심 요약 카드 */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 12 }}>
              <SummaryCard label="월 상환액" value={`${fmt(Math.round(monthlyPayment / 1000))}천원`}
                sub={repayType === "emi" ? "원리금균등" : "원금균등 (첫달 최대납입액)"} color="#3b82f6" />
              <SummaryCard label="실제 DSR" value={`${actualDSR.toFixed(1)}%`}
                sub={`한도 40% ${actualDSR > 40 ? "⚠️ 초과" : "✓ 이내"}`} 
                color={actualDSR > 40 ? "#ef4444" : "#10b981"} />
              <SummaryCard label="스트레스 DSR" value={`${stressDSR.toFixed(1)}%`}
                sub={`심사금리 ${(dsr_rate * 100).toFixed(2)}% → 연 ${fmt(Math.round(stressAnnualRepayment / 10000))}만원`}
                color={stressDSR > 40 ? "#ef4444" : "#f59e0b"} />
              <SummaryCard label="총 이자 비용" value={`${fmtM(Math.max(0, totalInterest / 10000))}원`}
                sub={`원금 대비 ${loanWon > 0 ? (totalInterest / loanWon * 100).toFixed(0) : 0}%`} color="#8b5cf6" />
            </div>

            {/* 대출 구조 분석 */}
            <Section title="📋 대출 구조 분석">
              <Row label="매매 가격" value={`${fmtM(propertyPrice)}원`} />
              <Row label="대출 금액" value={`${fmtM(loanAmount)}원`} accent="#60a5fa" />
              <Row label="자기자본" value={`${fmtM(equity)}원`} accent="#34d399" />
              <Row label="실제 LTV" value={`${ltvActual.toFixed(1)}%`} warn={ltvActual > ltvRate * 100} />
              <Row label="적용 금리" value={`${interestRate.toFixed(1)}%`} />
              <Row label="스트레스 가산금리" value={`+${(stressAdded * 100).toFixed(2)}%`} sub={`DSR 산정 금리: ${(dsr_rate * 100).toFixed(2)}%`} />
              <Row label="대출 기간" value={`${loanTerm}년 (${loanTerm * 12}개월)`} />
            </Section>

            {/* DSR 상세 */}
            <Section title="📊 DSR 상세 분석">

              {/* ① 실제 DSR */}
              <div style={{ background: "#0f172a", borderRadius: 10, padding: "14px 16px", marginBottom: 10 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: "#10b981", marginBottom: 10 }}>
                  ① 실제 DSR — 적용 금리 {interestRate.toFixed(1)}% 기준
                </div>
                <Row label="연소득" value={`${fmt(annualIncome)}만원`} />
                <Row label="신규 주담대 연간 원리금"
                  value={`${fmt(Math.round(annualRepayment / 10000))}만원`}
                  sub={`금리 ${interestRate.toFixed(1)}% / ${repayType === "emi" ? "원리금균등" : "원금균등 (금감원 기준: 원금/N+이자)"}`}
                  accent="#60a5fa"
                />
                <Row label="기존대출 연간 원리금"
                  value={existingLoan > 0 ? `${fmt(Math.round(existingAnnual))}만원` : "없음"}
                  sub={existingLoan > 0
                    ? existingLoanType === "overdraft" ? `마이너스통장 ${existingLoanRate.toFixed(1)}% / 10년 분할환산`
                    : existingLoanType === "credit" ? `신용대출 ${existingLoanRate.toFixed(1)}% / 7년 분할환산`
                    : `주담대 ${existingLoanRate.toFixed(1)}% / 잔여 ${existingLoanTerm}년`
                    : undefined}
                />
                <div style={{ height: 1, background: "#1e293b", margin: "8px 0" }} />
                <Row label="합산 연간 원리금"
                  value={`${fmt(Math.round(annualRepayment / 10000 + existingAnnual))}만원`}
                />
                <Row label="실제 DSR" value={`${actualDSR.toFixed(1)}%`}
                  warn={actualDSR > 40} accent={actualDSR > 40 ? undefined : "#10b981"}
                />
              </div>

              {/* ② 스트레스 DSR */}
              <div style={{ background: "#0f172a", borderRadius: 10, padding: "14px 16px", marginBottom: 12,
                border: "1px solid rgba(245,158,11,0.2)" }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: "#f59e0b", marginBottom: 10 }}>
                  ② 스트레스 DSR — 심사 금리 {(dsr_rate * 100).toFixed(2)}% 기준
                  <span style={{ fontWeight: 400, color: "#64748b", marginLeft: 8 }}>
                    ({interestRate.toFixed(1)}% + 스트레스 {(stressAdded * 100).toFixed(2)}%)
                  </span>
                </div>
                <Row label="연소득" value={`${fmt(annualIncome)}만원`} />
                <Row label="신규 주담대 연간 원리금 (심사 금리 적용)"
                  value={`${fmt(Math.round(stressAnnualRepayment / 10000))}만원`}
                  sub={`금리 ${(dsr_rate * 100).toFixed(2)}% 적용 / ${repayType === "emi" ? "원리금균등" : "원금균등 (금감원 기준: 원금/N+이자)"}`}
                  accent="#f59e0b"
                />
                <Row label="기존대출 연간 원리금"
                  value={existingLoan > 0 ? `${fmt(Math.round(existingAnnual))}만원` : "없음"}
                />
                <div style={{ height: 1, background: "#1e293b", margin: "8px 0" }} />
                <Row label="합산 연간 원리금 (스트레스)"
                  value={`${fmt(Math.round(stressAnnualRepayment / 10000 + existingAnnual))}만원`}
                />
                <Row label="스트레스 DSR" value={`${stressDSR.toFixed(1)}%`}
                  warn={stressDSR > 40} accent={stressDSR > 40 ? undefined : "#f59e0b"}
                />
                <Row label="DSR 한도 (은행권)" value="40%" />
              </div>

              {stressDSR > 40 && (
                <Alert type="error">
                  ⛔ 스트레스 DSR {stressDSR.toFixed(1)}%로 은행권 한도 40%를 초과합니다.<br />
                  최대 대출 가능액: {fmtM(maxLoan)}원
                </Alert>
              )}
            </Section>

            {/* 상환 스케줄 (연도별) */}
            <Section title={`📅 연도별 상환 계획 (${repayType === "emi" ? "원리금균등" : "원금균등"})`}>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr>
                      {[
                        "연도",
                        repayType === "emi" ? "월 납입액" : "월 납입액(연초)",
                        repayType === "equalPrincipal" ? "월 납입액(연말)" : null,
                        "연간 원금", "연간 이자", "잔여 원금"
                      ].filter(Boolean).map(h => (
                        <th key={h} style={{
                          padding: "8px 10px", textAlign: "right",
                          borderBottom: "1px solid #1e293b",
                          color: "#64748b", fontWeight: 500, fontSize: 12,
                        }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      // EMI: 한 번만 전체 잔액 시뮬레이션
                      const emiFixed = calcEMI(loanWon, actual_rate, totalMonths);
                      const balByYear = [loanWon]; // balByYear[yr] = yr년차 말 잔액
                      const emiAnnuals = []; // emiAnnuals[yr-1] = {annPrin, annInt}
                      let bal = loanWon;
                      let tempPrin = 0, tempInt = 0;
                      for (let m = 1; m <= totalMonths; m++) {
                        const interest = bal * actual_rate / 12;
                        const principal = emiFixed - interest;
                        tempPrin += principal;
                        tempInt += interest;
                        bal -= principal;
                        if (m % 12 === 0) {
                          emiAnnuals.push({ annPrin: tempPrin, annInt: tempInt, endBal: bal });
                          tempPrin = 0; tempInt = 0;
                        }
                      }

                      return Array.from({ length: Math.min(loanTerm, 15) }, (_, i) => {
                        const yr = i + 1;
                        const monthlyPrincipal = loanWon / totalMonths;

                        if (repayType === "emi") {
                          const { annPrin, annInt, endBal } = emiAnnuals[yr - 1] || { annPrin: 0, annInt: 0, endBal: 0 };
                          return (
                            <tr key={yr} style={{ borderBottom: "1px solid rgba(30,41,59,0.5)" }}>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#94a3b8" }}>{yr}년차</td>
                              <td style={{ padding: "7px 10px", textAlign: "right" }}>{fmt(Math.round(emiFixed / 1000))}천</td>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#60a5fa" }}>{fmt(Math.round(annPrin / 10000))}만</td>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#f87171" }}>{fmt(Math.round(annInt / 10000))}만</td>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#94a3b8" }}>{fmtM(Math.max(0, endBal) / 10000)}</td>
                            </tr>
                          );
                        } else {
                          const firstM = (yr - 1) * 12 + 1;
                          const lastM = Math.min(yr * 12, totalMonths);
                          let annPrin = 0, annInt = 0;
                          for (let m = firstM; m <= lastM; m++) {
                            annPrin += monthlyPrincipal;
                            annInt += (loanWon - monthlyPrincipal * (m - 1)) * actual_rate / 12;
                          }
                          const firstMonthly = calcEPMonthly(loanWon, actual_rate, totalMonths, firstM);
                          const lastMonthly = calcEPMonthly(loanWon, actual_rate, totalMonths, lastM);
                          const remBal = Math.max(0, loanWon - monthlyPrincipal * yr * 12);
                          return (
                            <tr key={yr} style={{ borderBottom: "1px solid rgba(30,41,59,0.5)" }}>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#94a3b8" }}>{yr}년차</td>
                              <td style={{ padding: "7px 10px", textAlign: "right" }}>{fmt(Math.round(firstMonthly / 1000))}천</td>
                              <td style={{ padding: "7px 10px", textAlign: "right" }}>{fmt(Math.round(lastMonthly / 1000))}천</td>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#60a5fa" }}>{fmt(Math.round(annPrin / 10000))}만</td>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#f87171" }}>{fmt(Math.round(annInt / 10000))}만</td>
                              <td style={{ padding: "7px 10px", textAlign: "right", color: "#94a3b8" }}>{fmtM(remBal / 10000)}</td>
                            </tr>
                          );
                        }
                      });
                    })()}
                    {loanTerm > 15 && (
                      <tr><td colSpan={6} style={{ textAlign: "center", color: "#475569", padding: 8, fontSize: 12 }}>... {loanTerm}년차까지 계속</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Section>

            {/* 규제 요약 */}
            <Section title="⚖️ 적용 규제 요약">
              <div style={{ display: "grid", gap: 6 }}>
                {[
                  ["지역", region === "regulated" ? "규제지역" : "비규제지역"],
                  ["차주 유형", { general: "일반", firstHome: "생애최초", realNeeds: "서민·실수요자" }[buyerType]],
                  ["적용 LTV", `${(ltvRate * 100).toFixed(0)}%`],
                  ["주택가격별 절대한도", absoluteMax === Infinity ? "없음" : `${fmtM(absoluteMax)}원`],
                  ["DSR 한도 (은행권)", "40%"],
                  ["스트레스 금리", `${(baseStress * 100).toFixed(2)}% × ${(stressApply * 100).toFixed(0)}% = +${(stressAdded * 100).toFixed(2)}%`],
                  ["대출 만기 최대", "30년"],
                ].map(([k, v]) => <Row key={k} label={k} value={v} />)}
              </div>
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── 서브 컴포넌트 ─────────────────────────────────────────────────────────────
function Section({ title, children }) {
  return (
    <div style={{
      background: "linear-gradient(135deg, #0f172a, #111827)",
      borderRadius: 14,
      border: "1px solid rgba(99,179,237,0.1)",
      padding: "18px 20px",
    }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: "#94a3b8", marginBottom: 14, letterSpacing: "0.3px" }}>{title}</div>
      {children}
    </div>
  );
}

function Select({ label, value, onChange, options }) {
  return (
    <div>
      <div style={{ fontSize: 12, color: "#64748b", marginBottom: 6 }}>{label}</div>
      <select value={value} onChange={e => onChange(e.target.value)} style={{
        width: "100%", padding: "9px 12px",
        background: "#1e293b", border: "1px solid #334155",
        borderRadius: 8, color: "#e2e8f0", fontSize: 13,
        cursor: "pointer",
      }}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

// 대출금액 전용 슬라이더 - DSR 한도 초과 구간을 빨간색으로 시각화
function LoanRangeInput({ label, value, onChange, ltvMax, dsrMax, format, subtext }) {
  const [inputVal, setInputVal] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const sliderMax = Math.max(ltvMax, 1);
  const isDsrExceeded = value > dsrMax;

  useEffect(() => {
    if (!editing) setInputVal(String(value));
  }, [value, editing]);

  const handleBlur = () => {
    setEditing(false);
    const parsed = Number(inputVal.replace(/,/g, ""));
    if (!isNaN(parsed)) {
      const clamped = Math.max(0, Math.min(sliderMax, Math.round(parsed / 100) * 100));
      onChange(clamped);
    } else {
      setInputVal(String(value));
    }
  };

  // 트랙 색상 비율 계산
  const pctDsr  = sliderMax > 0 ? Math.min(100, dsrMax  / sliderMax * 100) : 0;
  const pctVal  = sliderMax > 0 ? Math.min(100, value   / sliderMax * 100) : 0;
  const pctFill = sliderMax > 0 ? Math.min(100, Math.min(value, dsrMax) / sliderMax * 100) : 0;
  const pctRed  = isDsrExceeded
    ? Math.min(100, (value - dsrMax) / sliderMax * 100)
    : 0;

  // 그라디언트: [파란구간 0~min(val,dsr)] [빨간구간 dsr~val] [회색 val~max]
  const gradient = isDsrExceeded
    ? `linear-gradient(to right,
        #3b82f6 0%, #3b82f6 ${pctFill}%,
        #ef4444 ${pctFill}%, #ef4444 ${pctVal}%,
        #1e293b ${pctVal}%, #1e293b 100%)`
    : `linear-gradient(to right,
        #3b82f6 0%, #3b82f6 ${pctVal}%,
        #1e293b ${pctVal}%, #1e293b 100%)`;

  return (
    <div style={{ marginBottom: 16 }}>
      {/* 레이블 + 현재값 */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: "#64748b" }}>{label}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {editing ? (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input type="number" value={inputVal}
                onChange={e => setInputVal(e.target.value)}
                onBlur={handleBlur}
                onKeyDown={e => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") { setEditing(false); setInputVal(String(value)); }}}
                autoFocus
                style={{ width: 110, padding: "2px 6px", background: "#1e293b",
                  border: `1px solid ${isDsrExceeded ? "#ef4444" : "#3b82f6"}`,
                  borderRadius: 6, color: isDsrExceeded ? "#ef4444" : "#60a5fa",
                  fontSize: 14, fontWeight: 700, textAlign: "right" }}
              />
              <span style={{ fontSize: 12, color: "#64748b" }}>만원</span>
            </div>
          ) : (
            <span
              onClick={() => { setEditing(true); setInputVal(String(value)); }}
              style={{ fontSize: 14, fontWeight: 700,
                color: isDsrExceeded ? "#ef4444" : "#60a5fa",
                cursor: "text",
                borderBottom: `1px dashed ${isDsrExceeded ? "#ef444444" : "#3b82f644"}` }}
            >
              {format(value)}
              {isDsrExceeded && <span style={{ fontSize: 11, marginLeft: 6 }}>⚠️ DSR 초과</span>}
            </span>
          )}
        </div>
      </div>

      {/* 커스텀 트랙 슬라이더 */}
      <div style={{ position: "relative", height: 20, display: "flex", alignItems: "center" }}>
        {/* 커스텀 트랙 */}
        <div style={{
          position: "absolute", left: 0, right: 0, height: 6,
          borderRadius: 3, background: gradient,
          pointerEvents: "none",
        }} />
        {/* DSR 한도 마커 */}
        {dsrMax > 0 && dsrMax < sliderMax && (
          <div style={{
            position: "absolute",
            left: `calc(${pctDsr}% - 1px)`,
            width: 2, height: 14,
            background: "#f59e0b",
            borderRadius: 1,
            pointerEvents: "none",
            zIndex: 2,
          }} />
        )}
        {/* 실제 input[range] (투명하게 올려서 인터랙션만) */}
        <input type="range" min={0} max={sliderMax} step={100} value={Math.min(value, sliderMax)}
          onChange={e => { setEditing(false); onChange(Number(e.target.value)); }}
          style={{
            position: "absolute", left: 0, right: 0, width: "100%",
            opacity: 0, cursor: "pointer", height: 20, margin: 0,
            zIndex: 3,
          }}
        />
      </div>

      {/* 범례 + subtext */}
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4, fontSize: 11 }}>
        <span style={{ color: "#334155" }}>0원</span>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ color: "#60a5fa" }}>■ DSR 이내 ({fmtM(Math.min(value, dsrMax))}원)</span>
          {isDsrExceeded && (
            <span style={{ color: "#ef4444" }}>■ DSR 초과 ({fmtM(value - dsrMax)}원)</span>
          )}
          {dsrMax > 0 && dsrMax < sliderMax && (
            <span style={{ color: "#f59e0b" }}>│ DSR 한도</span>
          )}
        </div>
        <span style={{ color: "#334155" }}>{fmtM(sliderMax)}원</span>
      </div>

      {/* subtext */}
      {subtext && (
        <div style={{ fontSize: 11, color: "#475569", textAlign: "center", marginTop: 2 }}>{subtext}</div>
      )}

      {/* DSR 초과 시 경고 */}
      {isDsrExceeded && (
        <div style={{
          marginTop: 6, padding: "6px 10px",
          background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)",
          borderRadius: 6, fontSize: 11, color: "#fca5a5",
          display: "flex", justifyContent: "space-between",
        }}>
          <span>DSR 한도: {fmtM(dsrMax)}원</span>
          <span>초과액: {fmtM(value - dsrMax)}원 → 실제 대출 불가 구간</span>
        </div>
      )}
    </div>
  );
}

function RangeInput({ label, value, onChange, min, max, step, format, subtext, warn, warnText, accent = "#60a5fa", unit = "만원" }) {
  const [inputVal, setInputVal] = useState(String(value));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setInputVal(String(value));
  }, [value, editing]);

  const handleInputChange = (e) => {
    setInputVal(e.target.value);
  };
  const handleInputBlur = () => {
    setEditing(false);
    const parsed = Number(inputVal.replace(/,/g, ""));
    if (!isNaN(parsed)) {
      const clamped = Math.max(min, Math.min(max, Math.round(parsed / step) * step));
      onChange(clamped);
      setInputVal(String(clamped));
    } else {
      setInputVal(String(value));
    }
  };
  const handleInputKeyDown = (e) => {
    if (e.key === "Enter") e.target.blur();
    if (e.key === "Escape") { setEditing(false); setInputVal(String(value)); }
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: "#64748b" }}>{label}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {editing ? (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <input
                type="number"
                value={inputVal}
                onChange={handleInputChange}
                onBlur={handleInputBlur}
                onKeyDown={handleInputKeyDown}
                autoFocus
                style={{
                  width: 110, padding: "2px 6px",
                  background: "#1e293b", border: `1px solid ${accent}`,
                  borderRadius: 6, color: accent, fontSize: 14, fontWeight: 700,
                  textAlign: "right",
                }}
              />
              <span style={{ fontSize: 12, color: "#64748b" }}>{unit}</span>
            </div>
          ) : (
            <span
              style={{ fontSize: 14, fontWeight: 700, color: warn ? "#ef4444" : accent, cursor: "text", borderBottom: `1px dashed ${accent}44` }}
              onClick={() => { setEditing(true); setInputVal(String(value)); }}
              title="클릭해서 직접 입력"
            >
              {format(value)} {warn && <span style={{ fontSize: 11 }}>⚠️ {warnText}</span>}
            </span>
          )}
        </div>
      </div>
      <input type="range" min={min} max={max} step={step} value={Math.min(value, max)}
        onChange={e => { setEditing(false); onChange(Number(e.target.value)); }}
        style={{ width: "100%", accentColor: warn ? "#ef4444" : accent, cursor: "pointer" }}
      />
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#334155", marginTop: 2 }}>
        <span>{format(min)}</span>
        {subtext && <span style={{ color: "#475569", textAlign: "center", flex: 1 }}>{subtext}</span>}
        <span>{format(max)}</span>
      </div>
    </div>
  );
}

function Row({ label, value, accent, warn, sub }) {
  return (
    <div style={{
      display: "flex", justifyContent: "space-between", alignItems: "center",
      padding: "6px 0", borderBottom: "1px solid rgba(30,41,59,0.5)",
    }}>
      <span style={{ fontSize: 13, color: "#64748b" }}>{label}</span>
      <div style={{ textAlign: "right" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: warn ? "#ef4444" : accent || "#e2e8f0" }}>{value}</span>
        {sub && <div style={{ fontSize: 11, color: "#475569" }}>{sub}</div>}
      </div>
    </div>
  );
}

function SummaryCard({ label, value, sub, color }) {
  return (
    <div style={{
      background: "#0f172a",
      border: `1px solid ${color}33`,
      borderRadius: 12, padding: "16px",
    }}>
      <div style={{ fontSize: 11, color: "#64748b", marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color, letterSpacing: "-0.5px" }}>{value}</div>
      <div style={{ fontSize: 11, color: "#475569", marginTop: 4 }}>{sub}</div>
    </div>
  );
}

function Badge({ label, value, color, highlight, bottleneck }) {
  return (
    <div style={{
      background: highlight ? `${color}33` : `${color}22`,
      border: bottleneck ? "1.5px solid #ef4444" : `1px solid ${color}55`,
      borderRadius: 8, padding: "6px 12px",
      display: "flex", flexDirection: "column", gap: 1,
      position: "relative",
    }}>
      <span style={{ fontSize: 10, color: bottleneck ? "#fca5a5" : "#64748b" }}>
        {label}{bottleneck ? " ⚡병목" : ""}
      </span>
      <span style={{ fontSize: 13, fontWeight: 700, color: highlight ? "#e2e8f0" : bottleneck ? "#fca5a5" : "#94a3b8" }}>{value}</span>
    </div>
  );
}

function Alert({ children, type = "warn" }) {
  const bg = type === "error" ? "rgba(239,68,68,0.1)" : "rgba(245,158,11,0.1)";
  const border = type === "error" ? "rgba(239,68,68,0.3)" : "rgba(245,158,11,0.3)";
  const color = type === "error" ? "#fca5a5" : "#fcd34d";
  return (
    <div style={{
      background: bg, border: `1px solid ${border}`,
      borderRadius: 8, padding: "10px 14px",
      fontSize: 13, color, marginTop: 8, lineHeight: 1.6,
    }}>{children}</div>
  );
}
