"use client";
import { useState } from "react";
import ProjectTab from "@/components/project/ProjectTab";
import IssueHistoryTab from "@/components/IssueHistoryTab";
import KnowledgeBaseTab from "@/components/KnowledgeBaseTab";
import PrinciplesTab from "@/components/PrinciplesTab";

// 프로젝트 탭 하나에서 시작 · 진행 · 승인 · 결정 · CTO 대화를 모두 한다. 사용량은 프로젝트 탭 위쪽 상태 막대에 있다
const TABS = [
  { key: "project", label: "프로젝트", n: "01" },
  { key: "issues", label: "이슈 히스토리", n: "02" },
  { key: "knowledge", label: "지식 베이스", n: "03" },
  { key: "principles", label: "설계 원칙", n: "04" },
];

export default function Page() {
  const [tab, setTab] = useState("project");
  const [pending, setPending] = useState(0);

  return (
    <div className="wrap">
      <div className="eyebrow">Multi-Agent Development Pipeline</div>
      <h1>AI 에이전트 개발 파이프라인 대시보드</h1>
      <p className="sub">기획부터 납품까지, 사람은 CTO 에이전트와만 대화하며 전체 진행 상황을 확인합니다.</p>

      <div className="tabbar">
        {TABS.map((t) => (
          <button key={t.key} className={`tab-btn ${tab === t.key ? "active" : ""}`} onClick={() => setTab(t.key)}>
            <span className="n">{t.n}</span>{t.label}
            {t.key === "project" && pending > 0 && tab !== "project" && <span className="badge">확인 필요</span>}
          </button>
        ))}
      </div>

      {/* 프로젝트 탭은 다른 탭을 보는 동안에도 상태를 확인해 알림 · 배지를 띄우도록 숨기기만 한다 */}
      <div style={{ display: tab === "project" ? "block" : "none" }}><ProjectTab onPending={setPending} /></div>
      {tab === "issues" && <IssueHistoryTab />}
      {tab === "knowledge" && <KnowledgeBaseTab />}
      {tab === "principles" && <PrinciplesTab />}

      <footer>
        <span>ai-agent-pipeline · dashboard</span>
        <span>문서는 새 탭에서 열리며 HTML · MD 저장과 인쇄를 할 수 있습니다</span>
      </footer>
    </div>
  );
}
