import React, { useCallback, useState } from "react";
import { useStudio } from "../context";
import { useCenterQuery } from "../use-center-query";
import HelpNote from "./HelpNote";

export default function FirstSetup({ onModels }: { onModels: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="configuration-guide" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>首次使用引导</summary>
      {open && <SetupChecklist onModels={onModels} />}
    </details>
  );
}

function SetupChecklist({ onModels }: { onModels: () => void }) {
  const { call, data, go } = useStudio();
  const load = useCallback((): Promise<{ profiles: number; plans: number }> =>
    call("configuration.setupStatus", {}, { refreshSnapshot: false }), [call]);
  const { value: counts, error } = useCenterQuery(load, {
    key: `configuration.setupStatus:${data.mode}`,
    interval: 5000,
  });
  const steps = [
    {
      title: "模型 API",
      count: counts?.profiles,
      action: onModels,
      button: "配置模型 API",
    },
    {
      title: "计划",
      count: counts?.plans,
      action: () => go("plans"),
      button: "打开计划中心",
    },
  ];
  return (
    <section className="first-setup" aria-label="空间准备">
      <div className="first-setup-heading">
        <h2>空间准备</h2>
        <HelpNote label="准备顺序">
          先保存文本模型配置，再到计划中心选择模型、预算和授权。在模型 API 中核对实际连接状态。
        </HelpNote>
      </div>
      {!!error && <p role="status">暂时无法核对准备状态，可继续打开设置。</p>}
      <ol className="first-setup-steps">
        {steps.map((step, i) => (
          <li key={step.title}>
            <span className="first-setup-number" aria-hidden="true">
              {i + 1}
            </span>
            <div>
              <strong>{step.title}</strong>
              <span>
                {step.count === undefined
                  ? "检查中"
                  : step.count
                    ? `已保存 ${step.count} 项`
                    : "待设置"}
              </span>
            </div>
            <button type="button" onClick={step.action}>
              {step.button}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
