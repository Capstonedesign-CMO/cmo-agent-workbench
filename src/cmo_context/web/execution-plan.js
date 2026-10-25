// Shared read-only rendering: model copy is always escaped, never inserted as HTML.
window.CMOExecutionPlan = (() => {
  const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const list = values => `<ul>${values.map(v => `<li>${escape(v)}</li>`).join('')}</ul>`;
  function render(proposal, context) {
    const p = proposal.execution_plan;
    if (!p) return '<p class="execution-note">이전 규격의 제안입니다. 구체적인 실행안을 받으려면 다시 생성하세요.</p>';
    const metrics = p.follow_up_metric_refs.map(ref => {
      const m = ref.split('/').slice(1).reduce((v, k) => v?.[k.replace(/~1/g,'/').replace(/~0/g,'~')], context);
      return m?.label || ref;
    });
    const parameters = proposal.parameters || {};
    return `<section class="execution-plan" aria-label="구체적인 실행안">
      <span class="execution-mode">${p.mode === 'change' ? '변경안' : '수정 전 확인 작업'}</span>
      <h4>작업 위치</h4><p>${escape(p.target)}</p>
      ${p.current_text ? `<div class="execution-copy before"><h4>현재 문구 · 확보한 원문</h4><p>${escape(p.current_text)}</p></div>` : ''}
      ${p.replacement_text ? `<div class="execution-copy after"><h4>이 문구로 변경</h4><p>${escape(p.replacement_text)}</p></div>` : ''}
      ${parameters.price_won != null ? `<p>변경 가격: <strong>${escape(parameters.price_won)}원</strong></p>` : ''}
      ${parameters.budget_change_won != null ? `<p>광고비 변경액: <strong>${escape(parameters.budget_change_won)}원</strong></p>` : ''}
      ${p.checks_before_execution.length ? `<h4>${p.mode === 'check' ? '확인할 내용과 다음 행동' : '실행 전에 확인'}</h4>${list(p.checks_before_execution)}` : ''}
      <h4>완료 기준</h4><p>${escape(p.completion_check)}</p>
      <h4>실행 기록에 남길 내용</h4>${list(p.record_fields)}
      <h4>이후 살펴볼 지표</h4>${metrics.length ? list(metrics) : '<p>현재 연결된 추적 지표가 없습니다.</p>'}
      <p class="execution-note">수락과 실제 실행은 별도로 기록합니다. 이후 지표 변화만으로 이 작업의 효과를 확정하지 않습니다.</p>
    </section>`;
  }
  return {render};
})();
