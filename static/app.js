/* ==========================================================================
   CarbonBridge prototype — client

   Architecture
   ------------
   localStorage is the single source of truth for everything the farmer has
   done: their answers, their field, their batches, and how far through the
   season they are.

   The Flask server is stateless. It is asked to calculate things (income
   estimate, season totals) and to judge things (OTP, eligibility, evidence
   quality). It never remembers who is asking. The one exception is uploaded
   photo files, which must live server-side so their bytes can be hashed for
   duplicate detection.

   Screens are sections in one document, shown and hidden by a hash router.
   ========================================================================== */

(function () {
  "use strict";

  var STORE_KEY = "carbonbridge.kr.v1";
  var PREFS_KEY = "carbonbridge.prefs";
  var DEMO = window.SB_DEMO || {};
  var TRAINING = window.SB_TRAINING || [];
  var CONST = window.SB_CONST || {};
  var UNIT_LABEL = CONST.unit_label || { pyeong: "평", majigi: "마지기", ha: "ha" };

  /* ----------------------------------------------------------------------
     The eight dashboard stages.
     Every screen maps onto one of these. The farmer sees these, not the
     screens underneath.
     ---------------------------------------------------------------------- */
  var STAGES = [
    { key: "farm",         label: "논 등록" },
    { key: "eligibility",  label: "참여 확인" },
    { key: "training",     label: "안내 읽기" },
    { key: "producing",    label: "숯 만들기" },
    { key: "evidence",     label: "기록 점검" },
    { key: "verification", label: "검증" },
    { key: "issued",       label: "크레딧 발행" },
    { key: "paid",         label: "입금" }
  ];

  var VERIFY_STEPS = [
    { key: "collected", label: "자료 모음",
      note: "작업 기록이 사전 점검을 통과했습니다." },
    { key: "prepared",  label: "검증 서류 준비",
      note: "사진, 무게, 위치, 논 기록을 한데 묶었습니다." },
    { key: "submitted", label: "독립 검증기관에 제출",
      note: (DEMO.verifier || "검증기관") + "에 보냈습니다." },
    { key: "review",    label: "검토 중",
      note: "보통 4~6주 걸립니다." },
    { key: "moreinfo",  label: "추가 자료 요청",
      note: "검증기관이 사진 한 장을 더 요청했습니다." },
    { key: "complete",  label: "검증 완료",
      note: "검증기관이 검토를 마쳤습니다." }
  ];

  var SALE_STEPS = [
    { key: "issued",   label: "크레딧 발행", note: "등록부에 기록됐습니다." },
    { key: "listed",   label: "기업에 판매 등록", note: "탄소제거 크레딧을 사려는 기업에 내놓았습니다." },
    { key: "matched",  label: "살 기업을 찾음", note: "" },
    { key: "sold",     label: "판매 완료", note: "" },
    { key: "paying",   label: "입금 준비 중", note: "" }
  ];

  var CREDIT_CHAIN = ["발행", "판매 등록", "기업 연결", "판매", "사용 처리"];

  var ELIGIBILITY_QUESTIONS = [
    {
      id: "straw_practice",
      text: "작년에 볏짚을 어떻게 하셨나요?",
      why: "이 사업이 없었을 때와 비교하는 기준이 됩니다.",
      options: [
        { v: "burned", l: "태웠음" },
        { v: "left", l: "논에 그냥 뒀음" },
        { v: "incorporated", l: "갈아엎었음" },
        { v: "fodder", l: "소 먹이(조사료)로 팔았음" }
      ]
    },
    {
      id: "other_project",
      text: "이 논이 다른 탄소 사업에 이미 들어가 있나요?",
      why: "같은 논을 두 번 셀 수는 없습니다.",
      options: [{ v: "no", l: "아니요" }, { v: "yes", l: "예" }, { v: "unsure", l: "모르겠음" }]
    },
    {
      id: "prior_biochar",
      text: "전에 이 논 볏짚으로 숯을 만든 적이 있나요?",
      why: "돈을 받지 않고도 이미 하던 일이면 새 활동으로 인정되지 않을 수 있습니다.",
      options: [{ v: "no", l: "아니요" }, { v: "yes", l: "예" }]
    },
    {
      id: "legally_required",
      text: "법이나 군 규정으로 볏짚을 숯으로 만들어야 하나요?",
      why: "태우지 말라는 규정은 흔합니다. 숯으로 만드는 것 자체가 의무인지가 중요합니다.",
      options: [{ v: "no", l: "아니요" }, { v: "yes", l: "예" }, { v: "unsure", l: "모르겠음" }]
    },
    {
      id: "ownership",
      text: "본인 땅인가요, 빌린 땅인가요?",
      why: "땅 주인도 탄소 수익에 대해 말할 권리가 있습니다.",
      options: [{ v: "owner", l: "내 땅" }, { v: "tenant", l: "빌린 땅" }]
    },
    {
      id: "has_rights",
      text: "이 논을 사업에 넣어도 된다는 허락이 있나요?",
      why: "빌린 땅이면 땅 주인의 서면 동의가 필요합니다. 내 땅이면 '예'를 누르세요.",
      options: [{ v: "yes", l: "예" }, { v: "no", l: "아직 없음" }]
    },
    {
      id: "truck_access",
      text: "볏짚 수거 차량이 논 가까이 들어올 수 있나요?",
      why: "어려워도 참여할 수 있습니다. 모아 둘 자리를 함께 정합니다.",
      options: [{ v: "yes", l: "예" }, { v: "no", l: "어려움" }, { v: "unsure", l: "모르겠음" }]
    }
  ];

  /* ======================================================================
     STATE
     ====================================================================== */

  var defaultState = {
    stage: 0,
    onboarded: false,
    name: "",
    mobile: "",
    consented: false,
    estimate: null,
    estimateInput: null,
    farm: null,
    eligibility: null,
    trainingDone: false,
    trainingIndex: 0,
    batches: [],
    draft: null,
    verifyStep: 0,
    saleStep: 0,
    moreInfoDone: false,
    season: null,
    advance: null,
    seasonNumber: 1,
    history: [],
    visits: [],
    updates: []
  };

  var state = load();

  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return clone(defaultState);
      var parsed = JSON.parse(raw);
      var merged = clone(defaultState);
      Object.keys(parsed).forEach(function (k) {
        if (k in merged) merged[k] = parsed[k];
      });
      return merged;
    } catch (e) {
      return clone(defaultState);
    }
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) {
      /* Storage may be full or disabled. The app still works for this
         session; the farmer just loses progress on refresh. */
    }
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function addUpdate(text) {
    state.updates.unshift({ text: text, at: nowLabel() });
    state.updates = state.updates.slice(0, 6);
  }

  function setStage(n) {
    if (n > state.stage) state.stage = n;
  }

  /* ======================================================================
     SMALL HELPERS
     ====================================================================== */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  var krw = new Intl.NumberFormat("ko-KR");

  function won(n) {
    if (n === null || n === undefined || isNaN(n)) return "0\uC6D0";
    return krw.format(Math.round(n / 100) * 100) + "\uC6D0";
  }

  function wonRange(lo, hi) {
    return krw.format(Math.round(lo / 100) * 100) + "~" + won(hi);
  }

  function tonnes(t) {
    return (Math.round(t * 100) / 100).toLocaleString("ko-KR") + "\uD1A4";
  }

  function unitLabel(u) { return UNIT_LABEL[u] || u || ""; }

  function nowLabel() {
    return new Date().toLocaleDateString("ko-KR", {
      month: "long", day: "numeric"
    });
  }

  function showError(node, message) {
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
  }

  function clearError(node) {
    if (!node) return;
    node.textContent = "";
    node.hidden = true;
  }

  var toastTimer = null;
  function toast(message) {
    var node = $("#toast");
    node.textContent = message;
    node.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      node.classList.remove("is-on");
    }, 2600);
  }

  function busy(button, on, labelWhenBusy) {
    if (!button) return;
    if (on) {
      button.dataset.label = button.textContent;
      button.textContent = labelWhenBusy || "처리 중\u2026";
      button.disabled = true;
    } else {
      if (button.dataset.label) button.textContent = button.dataset.label;
      button.disabled = false;
    }
  }

  /* ======================================================================
     API
     ====================================================================== */

  function api(path, body) {
    return fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    })
      .then(function (res) {
        return res.json().catch(function () {
          throw new Error("서버 응답을 읽지 못했습니다.");
        }).then(function (data) {
          if (!res.ok || data.ok === false) {
            throw new Error(data.error || "문제가 생겼습니다. 다시 해 주세요.");
          }
          return data;
        });
      })
      .catch(function (err) {
        if (err instanceof TypeError) {
          throw new Error("서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
        }
        throw err;
      });
  }

  function apiUpload(file, slot) {
    var form = new FormData();
    form.append("photo", file);
    form.append("slot", slot);
    return fetch("/api/upload-evidence", { method: "POST", body: form })
      .then(function (res) {
        return res.json().catch(function () {
          throw new Error("사진을 올리지 못했습니다. 다시 해 주세요.");
        }).then(function (data) {
          if (!res.ok || data.ok === false) {
            throw new Error(data.error || "사진을 올리지 못했습니다. 다시 해 주세요.");
          }
          return data;
        });
      })
      .catch(function (err) {
        if (err instanceof TypeError) {
          throw new Error("서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
        }
        throw err;
      });
  }

  /* ======================================================================
     ROUTER

     Hash-based so no server-side catch-all route is needed. A guard keeps
     the farmer out of screens they have not reached yet — otherwise a
     bookmarked #/issued would show credits for a field that does not exist.
     ====================================================================== */

  var ROUTES = {
    "landing": { title: "CarbonBridge", open: true },
    "estimator": { title: "예상 금액", open: true },
    "estimate-result": { title: "예상 결과", open: true, needs: function () { return state.estimate; } },
    "signup": { title: "참여 신청", open: true },
    "consent": { title: "정보 동의", needs: function () { return state.onboarded; } },
    "farm": { title: "논 등록", needs: function () { return state.consented; } },
    "eligibility": { title: "참여 확인", needs: function () { return state.farm; } },
    "eligibility-result": { title: "참여 확인", needs: function () { return state.eligibility; } },
    "dashboard": { title: "처음 화면", needs: function () { return state.farm; } },
    "calendar": { title: "방문 달력", needs: function () { return state.farm; } },
    "training": { title: "알아 두실 것", needs: function () { return state.farm; } },
    "evidence": { title: "작업 기록", needs: function () { return state.trainingDone; } },
    "quality": { title: "기록 점검", needs: function () { return state.draft && state.draft.result; } },
    "verification": { title: "검증", needs: function () { return state.stage >= 5; } },
    "more-evidence": { title: "추가 자료", needs: function () { return state.stage >= 5; } },
    "issued": { title: "크레딧 발행", needs: function () { return state.stage >= 6 && state.season; } },
    "sale": { title: "판매", needs: function () { return state.stage >= 6 && state.season; } },
    "payment": { title: "입금", needs: function () { return state.stage >= 7 && state.season; } },
    "terms": { title: "비용과 약관", open: true }
  };

  var currentScreen = null;

  function fallbackScreen() {
    if (!state.farm) return state.estimate ? "estimate-result" : "landing";
    return "dashboard";
  }

  function go(name, replace) {
    var target = "#/" + name;
    if (replace) location.replace(target);
    else location.hash = target;
  }

  function route() {
    var name = (location.hash || "").replace(/^#\/?/, "") || "landing";
    var def = ROUTES[name];

    if (!def) {
      go(fallbackScreen(), true);
      return;
    }
    if (def.needs && !def.needs()) {
      var fb = fallbackScreen();
      toast("앞 단계를 먼저 마쳐 주세요.");
      go(fb, true);
      return;
    }

    show(name);
  }

  function show(name) {
    $$(".screen").forEach(function (s) {
      s.hidden = s.dataset.screen !== name;
    });
    currentScreen = name;

    var def = ROUTES[name] || {};
    var bar = $("#appbar");
    bar.hidden = (name === "landing");
    $("#appbar-title").textContent = def.title || "CarbonBridge";
    $("#btn-home").hidden = !state.farm;
    renderOnboardingProgress(name);

    if (RENDER[name]) RENDER[name]();
    if (speechSupported()) window.speechSynthesis.cancel();
    if (prefs.speak && name !== "training") setTimeout(speakScreen, 250);

    window.scrollTo(0, 0);
    var heading = $('.screen[data-screen="' + name + '"] h1');
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }

  function renderOnboardingProgress(name) {
    var flow = ["estimator", "estimate-result", "signup", "consent", "farm", "eligibility"];
    var index = flow.indexOf(name);
    var progress = $("#cb-prog");
    progress.hidden = index === -1;
    if (index !== -1) $("i", progress).style.width = ((index + 1) / flow.length * 100) + "%";
  }

  /* ======================================================================
     STAGE MODEL — what the farmer should do next
     ====================================================================== */

  function nextAction() {
    if (!state.farm) {
      return { title: "논을 등록해 주세요", body: "먼저 논이 어디에 있는지 알려 주셔야 합니다.", time: "3분쯤 걸립니다", cta: "논 등록하기", go: "farm" };
    }
    if (!state.eligibility) {
      return { title: "몇 가지 여쭤볼게요", body: "논과 볏짚에 대한 짧은 질문 일곱 개입니다.", time: "2분쯤 걸립니다", cta: "질문에 답하기", go: "eligibility" };
    }
    if (state.eligibility.status === "blocked") {
      return { title: "아직 신청할 수 없습니다", body: "답하신 내용 중에 신청을 막는 것이 있습니다.", time: "", cta: "무엇을 고칠지 보기", go: "eligibility-result" };
    }
    if (!state.trainingDone) {
      return { title: "알아 두실 것 읽기", body: "짧은 안내 여덟 장입니다. 첫 작업 전에 한 번만 보세요.", time: "5분쯤 걸립니다", cta: "안내 보기", go: "training" };
    }
    if (state.stage < 5) {
      if (state.batches.length === 0) {
        return { title: "첫 작업을 기록해 주세요", body: "숯을 만든 뒤 사진 세 장을 찍고 무게를 적습니다. 담당자가 대신 해 드려도 됩니다.", time: "4분쯤 걸립니다", cta: "작업 기록하기", go: "evidence" };
      }
      return {
        title: "더 기록하거나, 검증 신청하기",
        body: "작업 기록 " + state.batches.length + "건이 준비됐습니다. 더 기록하시거나 검증을 신청하세요.",
        time: "4분쯤 걸립니다",
        cta: "작업 더 기록하기",
        go: "evidence",
        alt: { cta: "검증 신청하기", act: "submit" }
      };
    }
    if (state.stage === 5) {
      var step = VERIFY_STEPS[state.verifyStep];
      if (step && step.key === "moreinfo" && !state.moreInfoDone) {
        return { title: "검증기관이 사진 한 장을 요청했어요", body: "숯을 뿌린 논 사진이 필요합니다. 7일 안에 보내 주세요.", time: "2분쯤 걸립니다", cta: "사진 보내기", go: "more-evidence" };
      }
      return { title: "검증이 진행 중입니다", body: "지금은 하실 일이 없습니다. 필요한 일이 생기면 알려 드립니다.", time: "", cta: "진행 상황 보기", go: "verification" };
    }
    if (state.stage === 6) {
      return { title: "크레딧이 발행됐습니다", body: "몇 톤이 발행됐고 앞으로 어떻게 되는지 보세요.", time: "", cta: "내 크레딧 보기", go: "issued" };
    }
    return { title: "입금이 끝났습니다", body: "올해 일이 모두 끝났습니다. 내역을 보시거나 내년에도 참여하세요.", time: "", cta: "입금 내역 보기", go: "payment" };
  }

  function stageNote() {
    switch (state.stage) {
      case 0: return "이제 막 시작했습니다.";
      case 1: return "논 등록을 마쳤습니다.";
      case 2: return "참여 확인을 마쳤습니다.";
      case 3: return "숯 만들 준비가 됐습니다.";
      case 4: return "올해 작업을 기록하고 있습니다.";
      case 5: return "독립 검증기관이 보고 있습니다.";
      case 6: return "크레딧이 등록부에 발행됐습니다.";
      default: return "올해 일이 끝났습니다.";
    }
  }

  /* ======================================================================
     RENDERERS
     ====================================================================== */

  var RENDER = {};

  /* --- estimator -------------------------------------------------------- */

  var PRACTICES = [
    { v: "burned", l: "논에서 태움" },
    { v: "left", l: "논에 그냥 둠" },
    { v: "incorporated", l: "갈아엎어 흙에 섞음" },
    { v: "fodder", l: "소 먹이(조사료)로 팖" },
    { v: "unsure", l: "잘 모르겠음" }
  ];

  var estPractice = null;
  var estUnit = "pyeong";
  var farmUnit = "pyeong";

  var UNIT_PLACEHOLDER = { pyeong: "2600", majigi: "13", ha: "0.87" };

  function setEstimatorUnit(unit) {
    estUnit = unit;
    $("#est-unit-label").textContent = unitLabel(unit);
    $("#est-size").placeholder = UNIT_PLACEHOLDER[unit] || "";
    $$("#form-estimate [data-unit]").forEach(function (button) {
      button.setAttribute("aria-pressed", button.dataset.unit === unit ? "true" : "false");
    });
  }

  RENDER.estimator = function () {
    var box = $("#est-practice");
    if (box.childElementCount === 0) {
      PRACTICES.forEach(function (p) {
        var b = el("button", "choice");
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", "false");
        b.dataset.value = p.v;
        b.appendChild(el("span", "choice-dot"));
        b.appendChild(el("span", null, p.l));
        b.addEventListener("click", function () {
          estPractice = p.v;
          $$(".choice", box).forEach(function (c) {
            var on = c === b;
            c.classList.toggle("is-on", on);
            c.setAttribute("aria-checked", on ? "true" : "false");
          });
          clearError($("#est-practice-err"));
        });
        box.appendChild(b);
      });
    }
    if (state.estimateInput) {
      $("#est-size").value = state.estimateInput.farm_size;
      estPractice = state.estimateInput.straw_practice;
      setEstimatorUnit(state.estimateInput.unit || "pyeong");
      $$(".choice", box).forEach(function (c) {
        var on = c.dataset.value === estPractice;
        c.classList.toggle("is-on", on);
        c.setAttribute("aria-checked", on ? "true" : "false");
      });
    }
  };

  RENDER.farm = function () {
    farmUnit = (state.estimate && state.estimate.unit) || farmUnit || "pyeong";
    $("#fm-unit-label").textContent = unitLabel(farmUnit);
    var sizeInput = $("#fm-size");
    if (state.estimate && !sizeInput.value) sizeInput.value = state.estimate.size_entered;
  };

  RENDER["estimate-result"] = function () {
    var e = state.estimate;
    if (!e) return;

    $("#er-stage").textContent = e.stage;
    $("#er-stage-note").textContent = e.stage_note;
    $("#er-income").textContent = e.income_high > 0 ? wonRange(e.income_low, e.income_high) : "0원";
    $("#er-disclaimer").textContent = e.disclaimer;
    $("#er-tonnes").textContent = e.tonnes_low + "~" + e.tonnes_high + "톤";
    $("#er-confidence").textContent = e.confidence;
    renderAllocation($("#er-split"));
    renderScenarios($("#er-scenarios"), e.scenarios || []);
    $("#er-practice-note").textContent = e.practice_note;
    renderEstimateChain(e);

    var minBox = $("#er-minimum-box");
    if (!e.minimum_note) {
      minBox.hidden = true;
    } else {
      minBox.hidden = false;
      $("#er-minimum-note").textContent = e.minimum_note;
    }

    var list = $("#er-assumptions");
    list.innerHTML = "";
    e.assumptions.forEach(function (a) { list.appendChild(el("li", null, a)); });

    var feats = $("#er-features");
    feats.innerHTML = "";
    (e.model_features.looked_up_automatically || []).forEach(function (f) {
      feats.appendChild(el("li", null, f));
    });
  };

  function renderScenarios(container, scenarios) {
    container.innerHTML = "";
    scenarios.forEach(function (sc) {
      var li = el("li", sc.is_base ? "is-farmer" : "");
      var main = el("div", "allocation-main");
      main.appendChild(el("strong", "allocation-label",
        "1톤에 " + won(sc.price) + (sc.is_base ? " (이 화면 기준)" : "")));
      main.appendChild(el("span", "allocation-detail", sc.label + " · 회사 몫 " + won(sc.company)));
      li.appendChild(main);
      li.appendChild(el("strong", "allocation-value allocation-money", won(sc.farmer)));
      container.appendChild(li);
    });
  }

  function renderEstimateChain(estimate) {
    var chain = $("#er-chain");
    chain.innerHTML = "";
    var items = [
      { value: estimate.straw_eligible_t + "톤", label: "볏짚" },
      { value: estimate.biochar_mass_t + "톤", label: "숯(바이오차)" },
      { value: estimate.tonnes_point + "톤", label: "인정 예상 탄소" }
    ];
    items.forEach(function (item, index) {
      var card = el("div");
      card.appendChild(el("b", null, item.value));
      card.appendChild(el("span", null, item.label));
      chain.appendChild(card);
      if (index < items.length - 1) chain.appendChild(el("em", null, "→"));
    });
  }

  /* --- eligibility ------------------------------------------------------ */

  var eligAnswers = {};

  RENDER.eligibility = function () {
    var box = $("#elig-questions");
    if (box.childElementCount > 0) return;

    ELIGIBILITY_QUESTIONS.forEach(function (q) {
      var wrap = el("fieldset", "field");
      var legend = el("legend", "label", q.text);
      wrap.appendChild(legend);

      var why = el("p", "hint", q.why);
      why.style.marginTop = "-4px";
      why.style.marginBottom = "10px";
      wrap.appendChild(why);

      var choices = el("div", "choices");
      choices.setAttribute("role", "radiogroup");
      q.options.forEach(function (opt) {
        var b = el("button", "choice");
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", "false");
        b.appendChild(el("span", "choice-dot"));
        b.appendChild(el("span", null, opt.l));
        b.addEventListener("click", function () {
          eligAnswers[q.id] = opt.v;
          $$(".choice", choices).forEach(function (c) {
            var on = c === b;
            c.classList.toggle("is-on", on);
            c.setAttribute("aria-checked", on ? "true" : "false");
          });
        });
        choices.appendChild(b);
      });
      wrap.appendChild(choices);

      var err = el("p", "err");
      err.hidden = true;
      err.dataset.for = q.id;
      err.setAttribute("role", "alert");
      wrap.appendChild(err);

      box.appendChild(wrap);
    });
  };

  RENDER["eligibility-result"] = function () {
    var r = state.eligibility;
    if (!r) return;

    var icon = $("#elig-icon");
    icon.className = "result-icon";
    if (r.status === "passed") {
      icon.classList.add("icon-good");
      icon.textContent = "\u2713";
    } else if (r.status === "more_info") {
      icon.classList.add("icon-warn");
      icon.textContent = "!";
    } else {
      icon.classList.add("icon-bad");
      icon.textContent = "\u2715";
    }

    $("#elig-title").textContent = r.headline;
    $("#elig-disclaimer").textContent = r.disclaimer;

    renderNoteBlock($("#elig-blocking"), r.blocking, "신청을 막는 것", "callout-bad", "issue-list");
    renderNoteBlock($("#elig-flags"), r.flags, "검증기관이 물어볼 것", "callout-warn", "warn-list");
    renderNoteBlock($("#elig-notes"), r.notes, "알아 두세요", "", "tick-list");

    var btn = $("#btn-elig-continue");
    btn.textContent = r.status === "blocked" ? "처음 화면으로" : "안내 보러 가기";
    btn.disabled = false;
  };

  function renderNoteBlock(container, items, heading, calloutClass, listClass) {
    container.innerHTML = "";
    if (!items || items.length === 0) return;
    var box = el("div", "callout " + calloutClass);
    box.appendChild(el("strong", null, heading));
    var ul = el("ul", "tick-list " + listClass);
    items.forEach(function (t) { ul.appendChild(el("li", null, t)); });
    box.appendChild(ul);
    container.appendChild(box);
  }

  /* --- dashboard -------------------------------------------------------- */

  RENDER.dashboard = function () {
    $("#dash-greeting").textContent =
      state.name ? state.name + "님, 안녕하세요" : "안녕하세요";
    $("#dash-season-label").textContent = seasonYear(state.seasonNumber) + "년 농사";

    var prog = $("#dash-progress");
    prog.innerHTML = "";
    var track = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    track.setAttribute("class", "journey-track");
    track.setAttribute("viewBox", "0 0 400 164");
    track.setAttribute("preserveAspectRatio", "none");
    track.setAttribute("aria-hidden", "true");
    var points = [[50, 43], [150, 43], [250, 43], [350, 43], [350, 121], [250, 121], [150, 121], [50, 121]];
    for (var p = 0; p < points.length - 1; p += 1) {
      var line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", points[p][0]);
      line.setAttribute("y1", points[p][1]);
      line.setAttribute("x2", points[p + 1][0]);
      line.setAttribute("y2", points[p + 1][1]);
      line.setAttribute("class", p < state.stage ? "is-done" : "");
      track.appendChild(line);
    }
    prog.appendChild(track);
    STAGES.forEach(function (s, i) {
      var li = el("li", "journey-node");
      if (i < state.stage) li.classList.add("is-done");
      if (i === state.stage) li.classList.add("is-now");
      if (i >= 4) li.classList.add("journey-lower");
      var marker = el("span", "journey-marker");
      marker.setAttribute("aria-hidden", "true");
      marker.innerHTML = stageSymbol(s.key, i < state.stage);
      li.appendChild(marker);
      li.appendChild(el("span", "p-label", s.label));
      if (i < state.stage) li.setAttribute("aria-label", s.label + ", 끝남");
      if (i === state.stage) li.setAttribute("aria-current", "step");
      prog.appendChild(li);
    });
    $("#dash-progress-count").textContent = STAGES.length + "단계 중 " + (state.stage + 1) + "단계";
    $("#dash-progress-step").textContent =
      (state.stage + 1) + "단계: " + STAGES[state.stage].label;
    $("#dash-progress-note").textContent = stageNote();

    var next = nextAction();
    $("#next-title").textContent = next.title;
    $("#next-body").textContent = next.body;
    $("#next-time").textContent = next.time;
    $("#next-time").hidden = !next.time;

    var btn = $("#btn-next-action");
    btn.textContent = next.cta;
    btn.onclick = function () {
      if (next.go) go(next.go);
    };

    var oldAlt = $("#btn-next-alt");
    if (oldAlt) oldAlt.remove();
    if (next.alt) {
      var alt = el("button", "linkbtn", next.alt.cta);
      alt.id = "btn-next-alt";
      alt.type = "button";
      alt.addEventListener("click", submitForVerification);
      $("#dash-next").appendChild(alt);
    }

    renderVisitCard();
    renderCreditGraph();
    renderIncomeCard();
    renderFarmCard();
    renderBatchCard();

    var ups = $("#dash-updates");
    ups.innerHTML = "";
    if (state.updates.length === 0) {
      ups.appendChild(el("li", null, "아직 소식이 없습니다. 일이 진행되면 여기에 알려 드립니다."));
    } else {
      state.updates.forEach(function (u) {
        var li = el("li", null, u.text);
        li.appendChild(el("span", "u-date", u.at));
        ups.appendChild(li);
      });
    }
  };

  /* Inline SVG keeps the journey clear on inexpensive phones without a font
     download or platform-dependent emoji artwork. */
  function stageSymbol(key, done) {
    if (done) return '<svg viewBox="0 0 24 24" focusable="false"><path d="M5 12.5l4.2 4.1L19.5 6.8"/></svg>';
    var symbols = {
      farm: '<svg viewBox="0 0 24 24" focusable="false"><path d="M4 19h16M6 16c1.7-4.5 4-6.8 6-6.8S16.3 11.5 18 16M12 9V5m0 0c2.7 0 4.5 1.4 5.5 3.2C14.7 8.4 13 7.2 12 5Z"/></svg>',
      eligibility: '<svg viewBox="0 0 24 24" focusable="false"><rect x="6" y="4" width="12" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h3"/></svg>',
      training: '<svg viewBox="0 0 24 24" focusable="false"><path d="M4 6.5c3-1.4 5.7-1 8 1.1 2.3-2.1 5-2.5 8-1.1v11c-3-1.4-5.7-1-8 1.1-2.3-2.1-5-2.5-8-1.1v-11Z"/><path d="M12 7.6v11"/></svg>',
      producing: '<svg viewBox="0 0 24 24" focusable="false"><path d="M12.1 3.5c1.3 3.2-1 4.7-1 6.7 0 1.2.8 2.1 1.8 2.1 1.5 0 2.3-1.5 1.8-3.2 3.2 2.2 4.3 4.6 4.3 7 0 3.1-2.6 5.4-6.9 5.4s-7-2.3-7-5.8c0-3.5 2.5-6.4 7-12.2Z"/></svg>',
      evidence: '<svg viewBox="0 0 24 24" focusable="false"><rect x="4" y="7" width="16" height="12" rx="2"/><path d="M8 7l1.2-2h5.6L16 7m-8 8 2.7-2.7 2.2 2.2 1.5-1.5L17 15.7"/></svg>',
      verification: '<svg viewBox="0 0 24 24" focusable="false"><circle cx="10" cy="10" r="5"/><path d="m14 14 5 5M8 10l1.4 1.4 2.7-3"/></svg>',
      issued: '<svg viewBox="0 0 24 24" focusable="false"><path d="M12 3.5 14.2 6l3.3-.2.7 3.2 2.6 2-1.7 2.8.5 3.2-3.1 1.2-1.4 2.9-3-1.2-3 1.2-1.4-2.9-3.1-1.2.5-3.2L3.3 11l2.6-2 .7-3.2 3.3.2L12 3.5Z"/><path d="m8.5 12.2 2.2 2.1 4.8-4.8"/></svg>',
      paid: '<svg viewBox="0 0 24 24" focusable="false"><path d="M4 7h16v11H4zM4 10h16M7 15h3"/></svg>'
    };
    return symbols[key] || symbols.farm;
  }

  function renderIncomeCard() {
    var money = $("#dash-income");
    var note = $("#dash-income-note");
    var advBtn = $("#btn-advance-open");

    if (state.stage >= 7 && state.season) {
      money.textContent = won(state.season.paid_out);
      note.textContent = DEMO.payment_date + "에 입금했습니다.";
      advBtn.hidden = true;
      return;
    }
    if (state.season) {
      money.textContent = won(state.season.farmer_payment - advanceTaken());
      note.textContent = "팔 수 있는 크레딧 " + state.season.credits_now +
        "톤 기준입니다. " + state.season.credits_buffer +
        "톤은 안전장치로 남겨 두고 팔지 않습니다.";
      advBtn.hidden = state.stage >= 7;
      return;
    }
    if (state.estimate) {
      money.textContent = state.estimate.income_high > 0 ?
        wonRange(state.estimate.income_low, state.estimate.income_high) : "0원";
      note.textContent = "예상치이며 확정된 돈이 아닙니다. 검증 결과와 판매 " +
        "가격에 따라 달라집니다.";
      advBtn.hidden = state.batches.length === 0;
      return;
    }
    money.textContent = "—";
    note.textContent = "논을 등록하시면 예상 금액이 나옵니다.";
    advBtn.hidden = true;
  }

  function farmSizeText(f) {
    var entered = f.size_entered !== undefined ? f.size_entered : f.farm_size;
    var text = Number(entered).toLocaleString("ko-KR") + unitLabel(f.unit);
    if (f.unit !== "pyeong" && CONST.hectares_per_unit) {
      var pyeong = f.farm_size / CONST.hectares_per_unit.pyeong;
      text += " (약 " + Math.round(pyeong).toLocaleString("ko-KR") + "평)";
    }
    return text;
  }

  function renderFarmCard() {
    var dl = $("#dash-farm");
    dl.innerHTML = "";
    if (!state.farm) return;
    var f = state.farm;
    kv(dl, "이름", f.field_name);
    kv(dl, "면적", farmSizeText(f));
    kv(dl, "작물", "벼");
    kv(dl, "땅", f.ownership === "tenant" ? "빌린 땅" : "내 땅");
    kv(dl, "논 번호", f.farm_id, true);
    if (f.boundary && f.boundary.length >= 3) {
      kv(dl, "경계", "점 " + f.boundary.length + "개 표시함");
    }
  }

  function renderBatchCard() {
    var card = $("#dash-batches-card");
    var list = $("#dash-batches");
    list.innerHTML = "";
    if (state.batches.length === 0) { card.hidden = true; return; }
    card.hidden = false;
    state.batches.forEach(function (b, i) {
      var li = el("li");
      var left = el("div");
      left.appendChild(el("span", "b-name", (i + 1) + "번째 작업"));
      left.appendChild(el("span", "b-meta", b.date + " · 숯 " + b.biochar_kg + "kg"));
      li.appendChild(left);
      li.appendChild(el("span", "b-meta", b.yield_pct ? "숯 비율 " + b.yield_pct + "%" : ""));
      list.appendChild(li);
    });
  }

  function kv(dl, key, value, mono) {
    var row = el("div");
    row.appendChild(el("dt", null, key));
    var dd = el("dd", mono ? "mono" : null, value);
    row.appendChild(dd);
    dl.appendChild(row);
  }

  /* --- training --------------------------------------------------------- */

  RENDER.training = function () {
    drawTraining();
  };

  function drawTraining() {
    var i = Math.max(0, Math.min(state.trainingIndex, TRAINING.length - 1));
    var card = TRAINING[i];
    if (!card) return;

    var prog = $("#train-progress");
    prog.innerHTML = "";
    TRAINING.forEach(function (_, n) {
      var d = el("span", "tp-dot");
      if (n < i) d.classList.add("is-done");
      if (n === i) d.classList.add("is-now");
      prog.appendChild(d);
    });
    prog.setAttribute("aria-label", TRAINING.length + "장 중 " + (i + 1) + "번째");

    var box = $("#train-card");
    box.innerHTML = "";
    var c = el("div", "train-card");
    var glyph = el("div", "tc-illustration");
    glyph.appendChild(trainingIllustration(card.icon));
    c.appendChild(glyph);
    c.appendChild(el("h2", "tc-title", card.title));
    c.appendChild(el("p", "tc-body", card.body));
    c.appendChild(el("p", "tc-count", TRAINING.length + "장 중 " + (i + 1) + "번째"));
    box.appendChild(c);

    $("#btn-train-prev").disabled = (i === 0);
    $("#btn-train-next").textContent =
      (i === TRAINING.length - 1) ? "다 읽었어요" : "다음";

    if (prefs.speak && currentScreen === "training") {
      speak(card.title + ". " + card.body);
    }
  }

  /* One small flat-shape scene per training card, drawn from primitives
     (no icon font, no external images — nothing with an unclear licence).
     A tiny 38px stroke icon used to sit here; it was too small to show
     anything a farmer could actually recognise, and for something like
     "how to run a kiln" a picture carries more than the sentence next to
     it. All eight scenes sit on the same paddy-tint ground so the set
     reads as one place across the deck, not eight unrelated icons.
     Colours are the palette hex values directly (same convention as the
     dashboard/card CSS, just not reachable via var() on SVG attributes). */
  function trainingIllustration(name) {
    var svgns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(svgns, "svg");
    svg.setAttribute("viewBox", "0 0 300 150");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-hidden", "true");

    function shape(tag, attrs) {
      var n = document.createElementNS(svgns, tag);
      for (var k in attrs) { if (attrs.hasOwnProperty(k)) n.setAttribute(k, attrs[k]); }
      svg.appendChild(n);
      return n;
    }

    shape("rect", { x: 0, y: 112, width: 300, height: 38, fill: "#DCFCE7" });

    var scenes = {
      /* Straw burning in the open: carbon drifting away as smoke, nothing
         left behind. */
      flame: function () {
        shape("path", { d: "M120 114 L150 70 L180 114 Z", fill: "#FEF3C7", stroke: "#B45309", "stroke-width": 2 });
        [128, 139, 150, 161, 172].forEach(function (x, i) {
          shape("line", { x1: x, y1: 112, x2: 150, y2: 80 - (i % 2) * 4, stroke: "#B45309", "stroke-width": 1.2, opacity: 0.5 });
        });
        shape("path", {
          d: "M150 44c9 12 15 18 15 27a15 15 0 0 1-30 0c0-6 3-9 6-12 0 6 3 9 6 9 0-9-3-15 3-24z",
          fill: "#C2410C"
        });
        shape("path", { d: "M156 40c6-10 2-18 8-26", fill: "none", stroke: "#5C6F64", "stroke-width": 3, "stroke-linecap": "round", opacity: 0.45 });
        shape("path", { d: "M165 47c8-9 4-19 13-25", fill: "none", stroke: "#5C6F64", "stroke-width": 3, "stroke-linecap": "round", opacity: 0.28 });
        shape("path", { d: "M173 55c10-6 8-17 19-21", fill: "none", stroke: "#5C6F64", "stroke-width": 3, "stroke-linecap": "round", opacity: 0.15 });
      },
      /* Ash versus biochar: pale dust that blows away, next to solid dark
         chunks that hold together. */
      layers: function () {
        [[58, 96, 5], [74, 101, 4], [48, 106, 5], [66, 108, 4], [86, 92, 4], [96, 102, 5]].forEach(function (p) {
          shape("circle", { cx: p[0], cy: p[1], r: p[2], fill: "#E0E7E1" });
        });
        shape("line", { x1: 150, y1: 55, x2: 150, y2: 112, stroke: "#E0E7E1", "stroke-width": 2, "stroke-dasharray": "4 5" });
        shape("rect", { x: 200, y: 74, width: 22, height: 18, rx: 4, fill: "#3B4B41" });
        shape("rect", { x: 183, y: 90, width: 34, height: 22, rx: 5, fill: "#0F1E15" });
        shape("rect", { x: 221, y: 98, width: 26, height: 16, rx: 4, fill: "#0F1E15" });
      },
      /* Gathering straw: some stalks left standing, one bundle tied and
         carried off. */
      stack: function () {
        [70, 82, 94, 106].forEach(function (x, i) {
          var lean = (i % 2) * 5;
          shape("path", {
            d: "M" + x + " 112 L" + x + " " + (80 - lean) + " Q " + (x + 5) + " " + (70 - lean) + " " + (x + 9) + " " + (76 - lean),
            stroke: "#B45309", "stroke-width": 2.4, fill: "none", "stroke-linecap": "round"
          });
        });
        shape("path", {
          d: "M205 112 C195 90 200 66 220 58 C240 66 245 90 235 112 Z",
          fill: "#FEF3C7", stroke: "#B45309", "stroke-width": 2
        });
        shape("line", { x1: 198, y1: 88, x2: 242, y2: 88, stroke: "#9A3412", "stroke-width": 3 });
      },
      /* The kiln running: straw fed in from the side, one steady flame,
         only a little smoke. */
      fire: function () {
        shape("ellipse", { cx: 150, cy: 70, rx: 30, ry: 7, fill: "#0F1E15" });
        shape("rect", { x: 120, y: 70, width: 60, height: 44, rx: 6, fill: "#3B4B41" });
        shape("path", { d: "M96 54 L119 72", stroke: "#B45309", "stroke-width": 6, "stroke-linecap": "round", opacity: 0.75 });
        shape("path", { d: "M90 62 L112 78", stroke: "#B45309", "stroke-width": 6, "stroke-linecap": "round" });
        shape("path", {
          d: "M150 40c7 9 11 14 11 20a11 11 0 0 1-22 0c0-4 2-7 4-9 0 4 2 6 4 6 0-6-2-11 3-17z",
          fill: "#C2410C"
        });
        shape("path", { d: "M159 36c4-6 1-10 4-15", fill: "none", stroke: "#5C6F64", "stroke-width": 2.2, "stroke-linecap": "round", opacity: 0.3 });
      },
      /* Stopping the burn at the right moment: water going onto the char
         while it is still dark, before it turns to ash. */
      drop: function () {
        shape("ellipse", { cx: 150, cy: 70, rx: 30, ry: 7, fill: "#0F1E15" });
        shape("rect", { x: 120, y: 70, width: 60, height: 44, rx: 6, fill: "#3B4B41" });
        shape("path", {
          d: "M150 52c4 5 6 8 6 11a6 6 0 0 1-12 0c0-2 1-4 2-5 0 2 1 3 2 3 0-3-1-6 2-9z",
          fill: "#9A3412", opacity: 0.75
        });
        shape("path", {
          d: "M150 16c5 7 8 12 8 17a8 8 0 0 1-16 0c0-5 3-10 8-17z",
          fill: "#5C6F64"
        });
        shape("path", { d: "M137 46c3-4 0-8 3-12", stroke: "#5C6F64", "stroke-width": 2.2, fill: "none", "stroke-linecap": "round", opacity: 0.4 });
        shape("path", { d: "M163 46c-3-4 0-8-3-12", stroke: "#5C6F64", "stroke-width": 2.2, fill: "none", "stroke-linecap": "round", opacity: 0.4 });
      },
      /* Working the biochar into the topsoil, and something growing from
         it afterwards. */
      sprout: function () {
        [[75, 125], [100, 133], [130, 121], [162, 131], [192, 123], [222, 134], [248, 119]].forEach(function (p) {
          shape("circle", { cx: p[0], cy: p[1], r: 3, fill: "#0F1E15", opacity: 0.55 });
        });
        shape("path", { d: "M150 112 L150 78", stroke: "#166534", "stroke-width": 3, "stroke-linecap": "round" });
        shape("path", { d: "M150 90c-4-10-16-12-22-8 3 11 14 14 22 8z", fill: "#166534" });
        shape("path", { d: "M150 82c4-10 16-12 22-8-3 11-14 14-22 8z", fill: "#166534" });
      },
      /* The kiln kept away from buildings, water within reach — the
         precautions, not the danger. */
      shield: function () {
        shape("ellipse", { cx: 61, cy: 86, rx: 17, ry: 4, fill: "#0F1E15" });
        shape("rect", { x: 44, y: 86, width: 34, height: 26, rx: 5, fill: "#3B4B41" });
        shape("path", {
          d: "M61 66c4 5 6 8 6 11a6 6 0 0 1-12 0c0-2 1-4 2-5 0 2 1 3 2 3 0-3-1-6 2-9z",
          fill: "#C2410C"
        });
        shape("line", { x1: 90, y1: 112, x2: 150, y2: 112, stroke: "#5C6F64", "stroke-width": 2, "stroke-dasharray": "3 5", opacity: 0.6 });
        shape("path", { d: "M170 92 L200 92 L195 116 L175 116 Z", fill: "#5C6F64" });
        shape("path", { d: "M175 92c3-8 17-8 20 0", fill: "none", stroke: "#3B4B41", "stroke-width": 2.4 });
        shape("path", {
          d: "M230 58l16 6v13c0 10-7 17-16 21-9-4-16-11-16-21V64z",
          fill: "none", stroke: "#C2410C", "stroke-width": 2.4
        });
        shape("path", {
          d: "M222 78l6 6 10-11", fill: "none", stroke: "#C2410C", "stroke-width": 2.4,
          "stroke-linecap": "round", "stroke-linejoin": "round"
        });
      },
      /* Photographing the whole heap, in daylight, not a close-up. */
      camera: function () {
        shape("circle", { cx: 245, cy: 34, r: 11, fill: "#B45309" });
        [0, 45, 90, 135, 180, 225, 270, 315].forEach(function (a) {
          var rad = a * Math.PI / 180;
          shape("line", {
            x1: 245 + Math.cos(rad) * 16, y1: 34 + Math.sin(rad) * 16,
            x2: 245 + Math.cos(rad) * 21, y2: 34 + Math.sin(rad) * 21,
            stroke: "#B45309", "stroke-width": 2, "stroke-linecap": "round"
          });
        });
        shape("path", { d: "M68 112 L148 112 L126 76 L90 76 Z", fill: "#FEF3C7", stroke: "#B45309", "stroke-width": 2 });
        shape("rect", { x: 178, y: 70, width: 70, height: 48, rx: 8, fill: "#0F1E15" });
        shape("rect", { x: 198, y: 58, width: 20, height: 14, rx: 3, fill: "#0F1E15" });
        shape("circle", { cx: 213, cy: 94, r: 16, fill: "#3B4B41" });
        shape("circle", { cx: 213, cy: 94, r: 9, fill: "#0F1E15" });
      }
    };

    (scenes[name] || scenes.layers)();
    return svg;
  }

  /* --- evidence --------------------------------------------------------- */

  function blankDraft() {
    return { photos: {}, gps: null, straw_kg: "", biochar_kg: "", result: null };
  }

  RENDER.evidence = function () {
    if (!state.draft) state.draft = blankDraft();
    $("#ev-title").textContent = (state.batches.length + 1) + "번째 작업 기록";

    $$('.screen[data-screen="evidence"] .photo-slot').forEach(function (slot) {
      restorePhotoSlot(slot, state.draft.photos[slot.dataset.slot]);
    });

    $("#ev-straw").value = state.draft.straw_kg || "";
    $("#ev-biochar").value = state.draft.biochar_kg || "";
    updateYieldHint();

    if (state.draft.gps) {
      $("#ev-gps-status").textContent =
        "위치를 기록했습니다: " + state.draft.gps.lat.toFixed(4) + ", " +
        state.draft.gps.lng.toFixed(4);
      $("#ev-gps-tick").hidden = false;
    } else {
      $("#ev-gps-status").textContent = "";
      $("#ev-gps-tick").hidden = true;
    }
    clearError($("#ev-err"));
    updateEvidenceProgress();
  };

  /* Five things make up a batch: three photos, one pair of weights, one
     GPS point. Shown at the top of the long form so the farmer can see how
     much is left without scrolling. */
  function updateEvidenceProgress() {
    var d = state.draft || blankDraft();
    var photosDone = ["straw", "kiln", "biochar"].filter(function (k) {
      return d.photos && d.photos[k];
    }).length;
    var weightsDone = !!(d.straw_kg && d.biochar_kg);
    var gpsDone = !!d.gps;
    var done = photosDone + (weightsDone ? 1 : 0) + (gpsDone ? 1 : 0);

    var node = $("#ev-progress");
    if (node) node.textContent = "5개 중 " + done + "개 끝남";

    var weightCard = $(".weight-card");
    if (weightCard) weightCard.classList.toggle("is-done", weightsDone);
    var gpsCard = $(".gps-card");
    if (gpsCard) gpsCard.classList.toggle("is-done", gpsDone);
  }

  function restorePhotoSlot(slot, entry) {
    var img = $(".ps-preview", slot);
    var meta = $(".ps-meta", slot);
    var tick = $(".ps-tick", slot);
    var label = $(".file-btn span", slot);

    if (entry && entry.url) {
      img.src = entry.url;
      img.hidden = false;
      img.alt = "이 단계에 올리신 사진";
      meta.hidden = false;
      meta.textContent = photoMetaText(entry);
      tick.hidden = false;
      slot.classList.add("is-done");
      if (label) label.textContent = "사진 바꾸기";
    } else {
      img.hidden = true;
      img.removeAttribute("src");
      meta.hidden = true;
      tick.hidden = true;
      slot.classList.remove("is-done");
      if (label) label.textContent = "사진 찍기 / 고르기";
    }
  }

  function photoMetaText(entry) {
    var bits = [
      entry.size_kb + "KB",
      new Date(entry.captured_at).toLocaleString("ko-KR", {
        month: "long", day: "numeric", hour: "2-digit", minute: "2-digit"
      })
    ];
    if (entry.is_duplicate) bits.push("전에 낸 사진과 같음");
    return bits.join(" · ");
  }

  function updateYieldHint() {
    var straw = parseFloat($("#ev-straw").value);
    var char = parseFloat($("#ev-biochar").value);
    var hint = $("#ev-yield-hint");
    if (!straw || !char || straw <= 0 || char <= 0) {
      hint.textContent = "보통 볏짚 무게의 30%쯤이 숯으로 나옵니다.";
      return;
    }
    var pct = (char / straw) * 100;
    hint.textContent = "볏짚의 " + pct.toFixed(0) + "%가 숯이 됐습니다.";
  }

  RENDER.quality = function () {
    var r = state.draft && state.draft.result;
    if (!r) return;

    var icon = $("#qc-icon");
    icon.className = "result-icon " + (r.status === "ready" ? "icon-good" : "icon-warn");
    icon.textContent = r.status === "ready" ? "✓" : "!";

    $("#qc-title").textContent = r.headline;
    $("#qc-summary").textContent = r.summary;
    $("#qc-disclaimer").textContent = r.disclaimer;

    renderNoteBlock($("#qc-issues"), r.issues, "이것을 고쳐 주세요", "callout-bad", "issue-list");
    renderNoteBlock($("#qc-warnings"), r.warnings, "한 번 확인해 주세요", "callout-warn", "warn-list");

    var sat = $("#qc-satellite");
    if (r.satellite) {
      sat.hidden = false;
      $("#qc-sat-head").textContent = r.satellite.headline;
      $("#qc-sat-detail").textContent = r.satellite.detail;
      $("#qc-sat-note").textContent = r.satellite.note;
    } else {
      sat.hidden = true;
    }

    var passed = $("#qc-passed");
    passed.innerHTML = "";
    (r.passed || []).forEach(function (p) { passed.appendChild(el("li", null, p)); });
    $("#qc-passed-wrap").hidden = (r.passed || []).length === 0;

    var primary = $("#btn-qc-primary");
    var secondary = $("#btn-qc-secondary");

    if (r.status === "ready") {
      primary.textContent = "이 기록 저장하기";
      primary.onclick = saveBatch;
      secondary.hidden = false;
      secondary.textContent = "돌아가서 고치기";
      secondary.onclick = function () { go("evidence"); };
    } else {
      primary.textContent = "돌아가서 고치기";
      primary.onclick = function () { go("evidence"); };
      secondary.hidden = true;
    }
  };

  /* --- verification ----------------------------------------------------- */

  RENDER.verification = function () {
    var track = $("#v-track");
    track.innerHTML = "";
    VERIFY_STEPS.forEach(function (s, i) {
      if (s.key === "moreinfo" && state.verifyStep < 4) return;
      var li = el("li");
      if (i < state.verifyStep) li.classList.add("is-done");
      if (i === state.verifyStep) {
        li.classList.add("is-now");
        li.setAttribute("aria-current", "step");
      }
      li.appendChild(document.createTextNode(s.label));
      if (s.note) li.appendChild(el("span", "v-note", s.note));
      track.appendChild(li);
    });

    var dl = $("#v-package");
    dl.innerHTML = "";
    kv(dl, "작업 기록", state.batches.length + "건");
    kv(dl, "사진", (state.batches.length * 3) + "장");
    kv(dl, "기록한 숯", totalBiochar() + "kg");
    kv(dl, "논 번호", state.farm ? state.farm.farm_id : "—", true);
    kv(dl, "기간", DEMO.verification_period);

    var btn = $("#btn-v-advance");
    var step = VERIFY_STEPS[state.verifyStep];

    if (!step) { btn.hidden = true; return; }
    btn.hidden = false;

    if (step.key === "moreinfo" && !state.moreInfoDone) {
      btn.textContent = "요청한 사진 보내기";
      btn.onclick = function () { go("more-evidence"); };
    } else if (step.key === "complete") {
      btn.textContent = "내 크레딧 보기";
      btn.onclick = function () { finishVerification(); };
    } else {
      btn.textContent = "다음 (시연용 진행)";
      btn.onclick = function () { advanceVerification(); };
    }
  };

  /* --- issued / sale / payment ----------------------------------------- */

  RENDER.issued = function () {
    var s = state.season;
    if (!s) return;
    $("#iss-total").textContent = s.credits_total;
    $("#iss-now").textContent = s.credits_now + "톤";
    $("#iss-held").textContent = s.credits_buffer + "톤";
    $("#iss-safeguard").textContent = s.buffer_note;
    $("#iss-context").textContent = s.context_note || "";

    var dl = $("#iss-record");
    dl.innerHTML = "";
    kv(dl, "검증 기간", DEMO.verification_period);
    kv(dl, "발행일", DEMO.issuance_date);
    kv(dl, "등록부 상태", "발행됨 (시연)");
    kv(dl, "일련번호", DEMO.registry_serial, true);
    kv(dl, "논 번호", state.farm ? state.farm.farm_id : "—", true);
    kv(dl, "기록한 숯", s.biochar_kg + "kg");
  };

  RENDER.sale = function () {
    var track = $("#sale-track");
    track.innerHTML = "";
    SALE_STEPS.forEach(function (s, i) {
      var li = el("li");
      if (i < state.saleStep) li.classList.add("is-done");
      if (i === state.saleStep) {
        li.classList.add("is-now");
        li.setAttribute("aria-current", "step");
      }
      li.appendChild(document.createTextNode(s.label));
      if (s.note) li.appendChild(el("span", "v-note", s.note));
      track.appendChild(li);
    });

    $("#sale-buyer-card").hidden = state.saleStep < 2;

    var chain = $("#sale-chain");
    chain.innerHTML = "";
    CREDIT_CHAIN.forEach(function (c, i) {
      var li = el("li", null, c);
      if (i < state.saleStep) li.classList.add("is-done");
      if (i === state.saleStep) li.classList.add("is-now");
      chain.appendChild(li);
    });

    var btn = $("#btn-sale-advance");
    if (state.saleStep >= SALE_STEPS.length - 1) {
      btn.textContent = "입금 내역 보기";
      btn.onclick = completePayment;
    } else {
      btn.textContent = "다음 (시연용 진행)";
      btn.onclick = function () {
        state.saleStep = Math.min(state.saleStep + 1, SALE_STEPS.length - 1);
        var label = SALE_STEPS[state.saleStep].label;
        addUpdate(label + ".");
        save();
        RENDER.sale();
        toast(label);
      };
    }
  };

  RENDER.payment = function () {
    var s = state.season;
    if (!s) return;
    $("#pay-amount").textContent = won(s.paid_out);

    var dl = $("#pay-details");
    dl.innerHTML = "";
    kv(dl, "입금일", DEMO.payment_date);
    kv(dl, "논", state.farm ? state.farm.field_name : "—");
    kv(dl, "판 크레딧", s.credits_now + "톤");
    kv(dl, "1톤 가격 (가정)", won(s.price_per_tonne || CONST.price_per_tonne));
    kv(dl, "농가 몫", (CONST.farmer_share_pct || 65) + "%");
    kv(dl, "산 곳", DEMO.buyer);
    kv(dl, "거래 번호", DEMO.payment_reference, true);

    var advBox = $("#pay-advance-box");
    if (state.advance) {
      advBox.hidden = false;
      $("#pay-advance-note").textContent =
        state.advance.date + "에 " + won(state.advance.amount) + "을 미리 받으셨습니다. " +
        "수수료 " + won(state.advance.fee) + "를 더한 " +
        won(state.advance.total) + "을 이번 입금에서 뺐습니다.";
    } else {
      advBox.hidden = true;
    }

    $("#pay-held-note").textContent =
      s.credits_buffer + "톤은 안전장치(영속성 버퍼)로 남겨 두었고 팔지 않습니다. " +
      "숯이 예상보다 빨리 분해될 경우를 대비한 몫입니다.";
  };

  /* --- terms ------------------------------------------------------------ */

  RENDER.terms = function () {
    var split = $("#terms-split");
    renderAllocation(split);

    var chain = $("#terms-chain");
    if (chain.childElementCount === 0) {
      [
        "1ha에서 한 해(1작)에 나오는 볏짚: 5톤으로 가정",
        "볏짚의 30%가 숯(바이오차)이 된다고 가정",
        "숯 1톤이 이산화탄소 1.5톤을 붙잡는다고 가정 (알려진 값 중 낮은 쪽)",
        "아산화질소(N₂O) 차감: " + (CONST.n2o_decided ? Math.round(CONST.n2o_deduction * 100) + "%" : "아직 정하지 않음 (지금은 0%)"),
        (CONST.buffer_share_pct || 20) + "%는 안전장치로 남기고 팔지 않음 (자체 설정한 보수적 가정)",
        "남은 양 × 크레딧 가격 × 농가 몫 " + (CONST.farmer_share_pct || 65) + "%",
        "그래서 1ha에 한 해 약 " + (CONST.net_t_per_ha || 1.8) + "톤입니다."
      ].forEach(function (t) { chain.appendChild(el("li", null, t)); });
    }
  };

  function renderAllocation(container) {
    if (!container) return;
    container.innerHTML = "";
    var farmerShare = CONST.farmer_share_pct || 65;
    var rows = [
      { pct: farmerShare, label: "농가 몫", detail: "농가에 입금", farmer: true },
      { pct: 14, label: "독립 검증", detail: "검증과 등록부 비용" },
      { pct: 13, label: "사업 운영", detail: "볏짚 수거, 숯 설비, 현장 담당자" },
      { pct: 8, label: "크레딧 판매", detail: "살 기업 찾기와 판매 관리" }
    ];
    rows.forEach(function (r) {
      var li = el("li", r.farmer ? "is-farmer" : "");
      var main = el("div", "allocation-main");
      main.appendChild(el("strong", "allocation-label", r.label));
      main.appendChild(el("span", "allocation-detail", r.detail));
      li.appendChild(main);
      li.appendChild(el("strong", "allocation-value", r.pct + "%"));
      container.appendChild(li);
    });
  }

  /* ======================================================================
     ACTIONS
     ====================================================================== */

  function totalBiochar() {
    return state.batches.reduce(function (sum, b) {
      return sum + (Number(b.biochar_kg) || 0);
    }, 0);
  }

  function seasonYear(n) {
    return 2025 + (n || 1);
  }

  function submitForVerification() {
    if (state.batches.length === 0) {
      toast("작업을 한 건 이상 먼저 기록해 주세요.");
      return;
    }
    setStage(5);
    state.verifyStep = 0;
    addUpdate("작업 기록을 검증 신청했습니다.");
    save();
    go("verification");
  }

  function advanceVerification() {
    state.verifyStep = Math.min(state.verifyStep + 1, VERIFY_STEPS.length - 1);
    var step = VERIFY_STEPS[state.verifyStep];
    addUpdate(step.label + ".");
    save();
    RENDER.verification();
    toast(step.label);
  }

  function finishVerification() {
    api("/api/season-summary", { batches: state.batches })
      .then(function (data) {
        state.season = {
          credits_total: data.credits_total,
          credits_now: data.credits_now,
          credits_buffer: data.credits_buffer,
          farmer_payment: data.farmer_payment,
          price_per_tonne: data.price_per_tonne,
          biochar_kg: data.biochar_kg,
          buffer_note: data.buffer_note,
          context_note: data.context_note,
          batch_count: data.batch_count,
          paid_out: 0
        };
        setStage(6);
        state.saleStep = 0;
        addUpdate("크레딧 " + data.credits_total + "톤이 발행됐습니다.");
        save();
        go("issued");
      })
      .catch(function (err) { toast(err.message); });
  }

  function completePayment() {
    var s = state.season;
    var deduction = advanceTaken();
    s.paid_out = Math.max(0, s.farmer_payment - deduction);
    setStage(7);
    addUpdate(won(s.paid_out) + "을 입금했습니다.");
    save();
    go("payment");
  }

  function advanceTaken() {
    return state.advance ? state.advance.total : 0;
  }

  function saveBatch() {
    var d = state.draft;
    state.batches.push({
      date: nowLabel(),
      straw_kg: Number(d.straw_kg),
      biochar_kg: Number(d.biochar_kg),
      yield_pct: d.result ? d.result.yield_pct : null,
      photos: Object.keys(d.photos).map(function (k) {
        return { slot: k, id: d.photos[k].id };
      }),
      gps: d.gps
    });
    setStage(4);
    addUpdate(state.batches.length + "번째 작업 기록이 사전 점검을 통과했습니다.");
    state.draft = blankDraft();
    save();
    toast("기록을 저장했습니다");
    go("dashboard");
  }

  function resetAll() {
    if (!confirm("모든 기록을 지우고 시연을 처음부터 다시 합니다. 계속할까요?")) return;
    try { localStorage.removeItem(STORE_KEY); } catch (e) {}
    state = clone(defaultState);
    estPractice = null;
    eligAnswers = {};
    $("#elig-questions").innerHTML = "";
    $("#est-practice").innerHTML = "";
    go("landing", true);
    location.reload();
  }

  /* ======================================================================
     GEOLOCATION
     ====================================================================== */

  function locate(statusNode, onDone) {
    if (!navigator.geolocation) {
      statusNode.textContent =
        "이 기기는 위치를 알려 줄 수 없습니다. 숫자로 직접 넣어 주세요.";
      return;
    }
    statusNode.textContent = "위치를 찾는 중\u2026";
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        onDone(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      },
      function (err) {
        var msg;
        if (err.code === 1) {
          msg = "위치 사용을 허락하지 않으셨습니다. 괜찮습니다. " +
                "지도를 누르거나 숫자로 직접 넣어 주세요.";
        } else if (err.code === 3) {
          msg = "위치 찾기가 오래 걸립니다. 다시 해 보시거나 직접 넣어 주세요.";
        } else {
          msg = "위치를 찾지 못했습니다. 지도를 누르거나 직접 넣어 주세요.";
        }
        statusNode.textContent = msg;
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
    );
  }

  /* ======================================================================
     MAP
     ====================================================================== */

  var map = null;
  var marker = null;
  var boundaryPoints = [];
  var boundaryLayer = null;
  var mapMode = "quick";

  function initMap() {
    if (map || typeof L === "undefined") {
      if (typeof L === "undefined") $("#map-fallback").hidden = false;
      return;
    }
    try {
      map = L.map("map", { attributionControl: true })
        .setView([DEMO.field_lat || 35.803, DEMO.field_lng || 126.88], 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 18,
        attribution: "\u00a9 OpenStreetMap"
      }).addTo(map);

      map.on("click", function (e) {
        if (mapMode === "precise") {
          addBoundaryPoint(e.latlng.lat, e.latlng.lng);
        } else {
          setMarker(e.latlng.lat, e.latlng.lng);
        }
      });
    } catch (e) {
      $("#map-fallback").hidden = false;
    }
  }

  function setMarker(lat, lng) {
    $("#fm-lat").value = lat.toFixed(6);
    $("#fm-lng").value = lng.toFixed(6);
    clearError($("#fm-loc-err"));
    if (!map) return;
    if (marker) marker.setLatLng([lat, lng]);
    else marker = L.marker([lat, lng]).addTo(map);
    map.setView([lat, lng], Math.max(map.getZoom(), 15));
  }

  function addBoundaryPoint(lat, lng) {
    boundaryPoints.push([lat, lng]);
    drawBoundary();
  }

  function drawBoundary() {
    if (!map) return;
    if (boundaryLayer) { map.removeLayer(boundaryLayer); boundaryLayer = null; }
    if (boundaryPoints.length >= 2) {
      boundaryLayer = L.polygon(boundaryPoints, {
        color: "#C2410C", weight: 2, fillOpacity: 0.15
      }).addTo(map);
    } else if (boundaryPoints.length === 1) {
      boundaryLayer = L.circleMarker(boundaryPoints[0], {
        radius: 5, color: "#C2410C"
      }).addTo(map);
    }
    updateBoundaryStatus();
  }

  function updateBoundaryStatus() {
    var node = $("#boundary-status");
    var n = boundaryPoints.length;
    if (n === 0) { node.textContent = "아직 찍은 점이 없습니다."; return; }
    if (n < 3) {
      node.textContent = "점 " + n + "개를 찍었습니다. 세 개 이상 찍어야 모양이 닫힙니다.";
      return;
    }
    var hectares = polygonHectares(boundaryPoints);
    var pyeong = Math.round(hectares / (CONST.hectares_per_unit ? CONST.hectares_per_unit.pyeong : 0.00033058));
    node.textContent = "점 " + n + "개를 찍었습니다. 약 " +
      pyeong.toLocaleString("ko-KR") + "평 (" + hectares.toFixed(2) + "ha)입니다.";
    var sizeInput = $("#fm-size");
    farmUnit = "pyeong";
    $("#fm-unit-label").textContent = unitLabel("pyeong");
    if (sizeInput) sizeInput.value = pyeong;
  }

  /* Shoelace formula on a local equirectangular projection. Accurate enough
     for a field a few hundred metres across. */
  function polygonHectares(points) {
    if (points.length < 3) return 0;
    var latRad = points[0][0] * Math.PI / 180;
    var mPerDegLat = 111132.0;
    var mPerDegLng = 111320.0 * Math.cos(latRad);
    var area = 0;
    for (var i = 0; i < points.length; i++) {
      var j = (i + 1) % points.length;
      var x1 = points[i][1] * mPerDegLng, y1 = points[i][0] * mPerDegLat;
      var x2 = points[j][1] * mPerDegLng, y2 = points[j][0] * mPerDegLat;
      area += (x1 * y2 - x2 * y1);
    }
    return Math.abs(area / 2) / 10000;
  }

  /* ======================================================================
     ADVANCE PAYMENT
     ====================================================================== */

  var ADVANCE_MAX_SHARE = 0.5;
  var ADVANCE_FEE_RATE = 0.06;

  function expectedPayment() {
    if (state.season) return state.season.farmer_payment;
    if (state.estimate) return state.estimate.income_low;
    return 0;
  }

  function advanceMax() {
    return Math.floor(expectedPayment() * ADVANCE_MAX_SHARE / 1000) * 1000;
  }

  function openAdvance() {
    var max = advanceMax();
    if (max <= 0) {
      toast("아직 미리 받을 수 있는 돈이 없습니다.");
      return;
    }
    $("#adv-amount").max = max;
    $("#adv-amount").value = "";
    $("#adv-max").textContent =
      "지금 최대 " + won(max) + "까지 받으실 수 있습니다. 예상 금액 중 낮은 쪽의 절반입니다.";
    $("#adv-summary").innerHTML = "";
    clearError($("#adv-err"));
    $("#advance-modal").hidden = false;
    $("#adv-amount").focus();
  }

  function updateAdvanceSummary() {
    var amount = parseFloat($("#adv-amount").value);
    var box = $("#adv-summary");
    box.innerHTML = "";
    if (!amount || amount <= 0) return;
    var fee = Math.round(amount * ADVANCE_FEE_RATE);
    var dl = el("dl", "kv");
    kv(dl, "지금 받는 돈", won(amount));
    kv(dl, "수수료 (" + Math.round(ADVANCE_FEE_RATE * 100) + "%)", won(fee));
    kv(dl, "나중에 빼는 돈", won(amount + fee));
    box.appendChild(dl);
    box.appendChild(el("p", "small",
      "크레딧이 예상보다 싸게 팔려도 이미 받으신 돈은 돌려주지 않으셔도 됩니다. 그 위험은 저희가 집니다."));
  }

  function confirmAdvance() {
    var amount = parseFloat($("#adv-amount").value);
    var max = advanceMax();
    var err = $("#adv-err");

    if (!amount || amount <= 0) {
      showError(err, "얼마가 필요하신지 적어 주세요.");
      return;
    }
    if (amount > max) {
      showError(err, "받으실 수 있는 " + won(max) + "보다 많습니다.");
      return;
    }
    var fee = Math.round(amount * ADVANCE_FEE_RATE);
    state.advance = {
      amount: amount,
      fee: fee,
      total: amount + fee,
      date: nowLabel()
    };
    addUpdate(won(amount) + "을 미리 보내 드렸습니다.");
    save();
    $("#advance-modal").hidden = true;
    toast("미리 받기를 신청했습니다");
    RENDER.dashboard();
  }

  /* ======================================================================
     PREFERENCES — big text and voice guidance
     Kept apart from the farm state so "reset demo" does not undo the
     reader's own display settings.
     ====================================================================== */

  var prefs = loadPrefs();

  function loadPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      return { big: !!p.big, speak: !!p.speak };
    } catch (e) {
      return { big: false, speak: false };
    }
  }

  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
  }

  function applyPrefs() {
    document.documentElement.classList.toggle("big-text", prefs.big);
    var big = $("#btn-bigtext");
    big.setAttribute("aria-pressed", prefs.big ? "true" : "false");
    $(".a11y-txt", big).textContent = prefs.big ? "글씨 보통" : "글씨 크게";
    var sp = $("#btn-speak");
    sp.setAttribute("aria-pressed", prefs.speak ? "true" : "false");
    $("#btn-speak-label").textContent = prefs.speak ? "소리 끄기" : "소리로 듣기";
    if (map) setTimeout(function () { map.invalidateSize(); }, 80);
  }

  /* --- speech (browser built-in, free, no API key) ----------------------- */

  var koVoice = null;

  function speechSupported() {
    return "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  }

  function pickVoice() {
    if (!speechSupported()) return;
    var voices = window.speechSynthesis.getVoices() || [];
    koVoice = voices.filter(function (v) { return /^ko/i.test(v.lang); })[0] || null;
  }

  /* Numbers like "188,000~235,000원" are read badly by most voices, so the
     range sign is spoken as a word. */
  function speakable(text) {
    return String(text || "")
      .replace(/~/g, " 에서 ")
      .replace(/·/g, ", ")
      .replace(/N₂O/g, "아산화질소")
      .replace(/CO₂/g, "이산화탄소")
      .replace(/\s+/g, " ")
      .trim();
  }

  function speak(text) {
    if (!speechSupported()) {
      toast("이 기기에서는 소리로 읽기를 쓸 수 없습니다.");
      return;
    }
    var synth = window.speechSynthesis;
    synth.cancel();
    var u = new SpeechSynthesisUtterance(speakable(text));
    u.lang = "ko-KR";
    u.rate = 0.9;
    if (koVoice) u.voice = koVoice;
    synth.speak(u);
  }

  function stopSpeaking() {
    if (speechSupported()) window.speechSynthesis.cancel();
  }

  var SPEAK_SELECTORS = [
    "h1", ".stage-tag", ".screen-sub", ".money-label", ".money-value",
    ".next-title", ".next-body", "#dash-visit .card-label", ".visit-title",
    ".tc-title", ".tc-body", ".credit-total", ".credit-total-label",
    "#cal-detail"
  ];

  function screenText(name) {
    var root = $('.screen[data-screen="' + name + '"]');
    if (!root) return "";
    var parts = [];
    $$(SPEAK_SELECTORS.join(","), root).forEach(function (node) {
      if (node.closest("[hidden]")) return;
      var t = (node.textContent || "").trim();
      if (t && parts.indexOf(t) === -1) parts.push(t);
    });
    return parts.join(". ");
  }

  function speakScreen() {
    if (currentScreen) speak(screenText(currentScreen));
  }

  /* ======================================================================
     HELP CHATBOT
     Rule-based FAQ on the server (/api/chat). No AI service, no API key.
     ====================================================================== */

  var Recognition = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  var chatStarted = false;

  function chatContext() {
    var nv = nextVisit();
    var ctx = { name: state.name || "" };
    if (nv) ctx.next_visit = { when: visitWhen(nv), title: visitInfo(nv).title };
    if (state.estimate && state.estimate.income_high > 0) {
      ctx.income_text = wonRange(state.estimate.income_low, state.estimate.income_high);
    }
    return ctx;
  }

  function chatBubble(text, who) {
    var row = el("div", "chat-row chat-" + who);
    var bubble = el("div", "chat-bubble", text);
    row.appendChild(bubble);
    if (who === "bot") {
      var listen = el("button", "chat-listen", "🔊 듣기");
      listen.type = "button";
      listen.setAttribute("aria-label", "이 답을 소리로 듣기");
      listen.addEventListener("click", function () { speak(text); });
      row.appendChild(listen);
    }
    var log = $("#chat-log");
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
  }

  function renderSuggestions(list) {
    var box = $("#chat-suggest");
    box.innerHTML = "";
    (list || []).forEach(function (q) {
      var b = el("button", "chat-chip", q);
      b.type = "button";
      b.addEventListener("click", function () { sendChat(q); });
      box.appendChild(b);
    });
  }

  function sendChat(message) {
    message = (message || "").trim();
    if (!message) return;
    chatBubble(message, "me");
    $("#chat-input").value = "";
    api("/api/chat", { message: message, context: chatContext() })
      .then(function (data) {
        chatBubble(data.answer, "bot");
        renderSuggestions(data.suggestions);
        if (prefs.speak) speak(data.answer);
      })
      .catch(function (err) { chatBubble(err.message, "bot"); });
  }

  function openChat() {
    $("#chat").hidden = false;
    if (!chatStarted) {
      chatStarted = true;
      var hello = (state.name ? state.name + "님, " : "") +
        "안녕하세요. 궁금한 것을 아래 버튼으로 누르시거나 적어 주세요.";
      chatBubble(hello, "bot");
      renderSuggestions([
        "돈은 언제 받아요?", "다음 방문은 언제예요?", "돈이 드나요?",
        "바이오차가 뭐예요?", "볏짚은 어떻게 해요?", "담당자와 통화하고 싶어요"
      ]);
      if (prefs.speak) speak(hello);
    }
    setTimeout(function () { $("#chat-input").focus(); }, 50);
  }

  function closeChat() {
    $("#chat").hidden = true;
    $("#btn-chat-open").focus();
  }

  function listenOnce() {
    if (!Recognition) return;
    var rec = new Recognition();
    rec.lang = "ko-KR";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    var mic = $("#btn-chat-mic");
    mic.classList.add("is-on");
    toast("말씀하세요…");
    rec.onresult = function (e) {
      var said = e.results[0][0].transcript;
      sendChat(said);
    };
    rec.onerror = function () { toast("잘 듣지 못했습니다. 다시 눌러 주세요."); };
    rec.onend = function () { mic.classList.remove("is-on"); };
    rec.start();
  }

  /* ======================================================================
     VISIT CALENDAR
     Visit dates live in localStorage with the rest of the farm state. In
     the demo they are generated from the registration date; a real service
     would receive them from field staff.
     ====================================================================== */

  var WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

  var VISIT_TYPES = {
    collect: { title: "볏짚 수거", time: "오전 9시~12시",
               note: "볏짚을 논 한쪽에 모아 두세요. 태우지 마세요." },
    apply:   { title: "숯 뿌리기", time: "오전 10시~오후 2시",
               note: "만든 숯을 논에 무료로 뿌려 드립니다. 이날 사진도 함께 찍습니다." },
    verify:  { title: "검증기관 현장 확인", time: "오후 2시~4시",
               note: "검증기관 직원이 논을 둘러봅니다. 꼭 계시지 않아도 됩니다." },
    request: { title: "상담 요청", time: "담당자가 전화로 시간을 정합니다",
               note: "요청하신 날입니다. 담당자가 전화로 확인드립니다." }
  };

  function ymd(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function parseYmd(str) {
    var p = String(str).split("-");
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }

  function todayYmd() { return ymd(new Date()); }

  function addDaysSkipSunday(base, days) {
    var d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
    if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    return d;
  }

  function ensureVisits() {
    if (!state.farm || (state.visits && state.visits.length)) return;
    var base = state.farm.registered_at ? new Date(state.farm.registered_at) : new Date();
    state.visits = [
      { id: "v-collect", type: "collect", date: ymd(addDaysSkipSunday(base, 4)) },
      { id: "v-apply", type: "apply", date: ymd(addDaysSkipSunday(base, 18)) },
      { id: "v-verify", type: "verify", date: ymd(addDaysSkipSunday(base, 52)) }
    ];
  }

  function visitInfo(v) { return VISIT_TYPES[v.type] || VISIT_TYPES.request; }

  function dateLabel(str) {
    var d = parseYmd(str);
    return (d.getMonth() + 1) + "월 " + d.getDate() + "일 (" + WEEKDAYS[d.getDay()] + ")";
  }

  function visitWhen(v) {
    var info = visitInfo(v);
    return dateLabel(v.date) + " " + info.time;
  }

  function sortedVisits() {
    return (state.visits || []).slice().sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });
  }

  function nextVisit() {
    var today = todayYmd();
    return sortedVisits().filter(function (v) { return v.date >= today; })[0] || null;
  }

  function daysUntil(str) {
    var t = new Date(); t = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    return Math.round((parseYmd(str) - t) / 86400000);
  }

  function renderVisitCard() {
    var card = $("#dash-visit");
    var v = nextVisit();
    if (!v) {
      $("#dash-visit-title").textContent = "예정된 방문이 없습니다";
      $("#dash-visit-note").textContent = "달력에서 상담을 요청하실 수 있습니다.";
      $(".vd-month", card).textContent = "";
      $(".vd-day", card).textContent = "—";
      $(".vd-wd", card).textContent = "";
      return;
    }
    var d = parseYmd(v.date);
    var info = visitInfo(v);
    var left = daysUntil(v.date);
    $(".vd-month", card).textContent = (d.getMonth() + 1) + "월";
    $(".vd-day", card).textContent = d.getDate();
    $(".vd-wd", card).textContent = WEEKDAYS[d.getDay()] + "요일";
    $("#dash-visit-title").textContent =
      info.title + " · " + (left === 0 ? "오늘" : left === 1 ? "내일" : left + "일 뒤");
    $("#dash-visit-note").textContent = dateLabel(v.date) + " " + info.time + ". " + info.note;
  }

  var calMonth = null;
  var calSelected = null;

  RENDER.calendar = function () {
    ensureVisits();
    if (!calMonth) {
      var nv = nextVisit();
      var base = nv ? parseYmd(nv.date) : new Date();
      calMonth = new Date(base.getFullYear(), base.getMonth(), 1);
      calSelected = nv ? nv.date : todayYmd();
    }
    drawCalendar();
  };

  function drawCalendar() {
    $("#cal-title").textContent = calMonth.getFullYear() + "년 " + (calMonth.getMonth() + 1) + "월";
    var grid = $("#cal-grid");
    grid.innerHTML = "";

    WEEKDAYS.forEach(function (w, i) {
      var h = el("div", "cal-wd" + (i === 0 ? " is-sun" : i === 6 ? " is-sat" : ""), w);
      h.setAttribute("role", "columnheader");
      grid.appendChild(h);
    });

    var byDate = {};
    (state.visits || []).forEach(function (v) {
      (byDate[v.date] = byDate[v.date] || []).push(v);
    });

    var firstDay = calMonth.getDay();
    var daysInMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 0).getDate();
    var today = todayYmd();

    for (var b = 0; b < firstDay; b++) grid.appendChild(el("div", "cal-cell is-empty"));

    for (var day = 1; day <= daysInMonth; day++) {
      var date = new Date(calMonth.getFullYear(), calMonth.getMonth(), day);
      var key = ymd(date);
      var cell = el("button", "cal-cell");
      cell.type = "button";
      cell.dataset.date = key;
      if (date.getDay() === 0) cell.classList.add("is-sun");
      if (date.getDay() === 6) cell.classList.add("is-sat");
      if (key === today) cell.classList.add("is-today");
      if (key === calSelected) cell.classList.add("is-selected");
      cell.appendChild(el("span", "cal-num", String(day)));
      var label = (calMonth.getMonth() + 1) + "월 " + day + "일";
      var visits = byDate[key] || [];
      if (visits.length) {
        cell.classList.add("has-visit", "type-" + visits[0].type);
        var tag = el("span", "cal-tag", visitInfo(visits[0]).title.split(" ")[0]);
        cell.appendChild(tag);
        label += ", " + visits.map(function (v) { return visitInfo(v).title; }).join(", ");
      }
      if (key === today) label += ", 오늘";
      cell.setAttribute("aria-label", label);
      cell.addEventListener("click", (function (k) {
        return function () {
          calSelected = k;
          drawCalendar();
          if (prefs.speak) speak(($("#cal-detail").textContent || ""));
        };
      })(key));
      grid.appendChild(cell);
    }

    drawCalendarDetail(byDate);
    drawVisitList();
  }

  function drawCalendarDetail(byDate) {
    var box = $("#cal-detail");
    box.innerHTML = "";
    if (!calSelected) return;
    box.appendChild(el("span", "card-label", dateLabel(calSelected)));
    var visits = byDate[calSelected] || [];
    if (visits.length) {
      visits.forEach(function (v) {
        var info = visitInfo(v);
        var item = el("div", "cal-item type-" + v.type);
        item.appendChild(el("p", "visit-title", info.title));
        item.appendChild(el("p", "small", info.time));
        item.appendChild(el("p", "small", info.note));
        if (v.type === "request") {
          var cancel = el("button", "linkbtn linkbtn-danger", "상담 요청 취소");
          cancel.type = "button";
          cancel.addEventListener("click", function () {
            state.visits = state.visits.filter(function (x) { return x.id !== v.id; });
            addUpdate(dateLabel(v.date) + " 상담 요청을 취소했습니다.");
            save();
            drawCalendar();
            toast("상담 요청을 취소했습니다");
          });
          item.appendChild(cancel);
        }
        box.appendChild(item);
      });
      return;
    }
    box.appendChild(el("p", "small", "이날은 방문 일정이 없습니다."));
    if (calSelected >= todayYmd()) {
      var req = el("button", "btn btn-primary btn-block", "이날 담당자 방문 요청하기");
      req.type = "button";
      req.addEventListener("click", function () {
        state.visits.push({ id: "r-" + Date.now(), type: "request", date: calSelected });
        addUpdate(dateLabel(calSelected) + " 상담을 요청했습니다.");
        save();
        drawCalendar();
        toast("방문을 요청했습니다. 담당자가 전화드립니다.");
      });
      box.appendChild(req);
    }
  }

  function drawVisitList() {
    var list = $("#cal-list");
    list.innerHTML = "";
    var today = todayYmd();
    var upcoming = sortedVisits().filter(function (v) { return v.date >= today; });
    if (!upcoming.length) {
      list.appendChild(el("li", null, "예정된 방문이 없습니다."));
      return;
    }
    upcoming.forEach(function (v) {
      var info = visitInfo(v);
      var li = el("li", "type-" + v.type);
      var btn = el("button", "visit-row");
      btn.type = "button";
      btn.appendChild(el("i", "cal-dot type-" + v.type));
      var txt = el("span");
      txt.appendChild(el("strong", null, info.title));
      txt.appendChild(el("span", "small", visitWhen(v)));
      btn.appendChild(txt);
      btn.addEventListener("click", function () {
        var d = parseYmd(v.date);
        calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
        calSelected = v.date;
        drawCalendar();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  /* ======================================================================
     CUMULATIVE CREDIT GRAPH
     One entity (this farm's credits), so one hue: solid line for what is
     recorded, dashed for the projection. The projection is labelled as
     not guaranteed everywhere it appears.
     ====================================================================== */

  var PROJECT_YEARS = 4;

  function netCreditsFromBiochar(kg) {
    var c = CONST.co2e_per_t_biochar || 1.5;
    var n2o = CONST.n2o_deduction || 0;
    var buf = CONST.buffer_share !== undefined ? CONST.buffer_share : 0.2;
    return (kg / 1000) * c * (1 - n2o) * (1 - buf);
  }

  function annualProjection() {
    if (state.estimate && state.estimate.tonnes_point !== undefined) return state.estimate.tonnes_point;
    if (state.farm) return state.farm.farm_size * (CONST.net_t_per_ha || 1.8);
    return 0;
  }

  function creditSeries() {
    var actual = [{ label: "시작", value: 0 }];
    var cum = 0;
    (state.history || []).forEach(function (h) {
      cum += h.credits;
      actual.push({ label: seasonYear(h.season) + "년", value: cum });
    });
    var current = state.season ? state.season.credits_now : netCreditsFromBiochar(totalBiochar());
    cum += current;
    actual.push({ label: seasonYear(state.seasonNumber) + "년", value: cum, current: true });

    var proj = [{ label: actual[actual.length - 1].label, value: cum }];
    var annual = annualProjection();
    for (var k = 1; k <= PROJECT_YEARS; k++) {
      proj.push({ label: seasonYear(state.seasonNumber + k) + "년", value: cum + annual * k });
    }
    return { actual: actual, proj: proj, total: cum, annual: annual };
  }

  function niceMax(v) {
    if (v <= 0) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(v)));
    var steps = [1, 2, 2.5, 5, 10];
    for (var i = 0; i < steps.length; i++) {
      if (steps[i] * mag >= v) return steps[i] * mag;
    }
    return 10 * mag;
  }

  function fmtT(v) {
    return (Math.round(v * 100) / 100).toLocaleString("ko-KR");
  }

  function renderCreditGraph() {
    var data = creditSeries();
    $("#cg-total").textContent = "지금까지 " + fmtT(data.total) + "톤";
    $("#cg-total-note").textContent = data.total > 0 ?
      (state.season ? "(검증 후 발행된 양)" :
        (state.history || []).length ? "(올해 몫은 검증 전 예상치)" : "(검증 전 예상치)") :
      "· 첫 작업을 기록하면 여기에 쌓입니다";

    var svgns = "http://www.w3.org/2000/svg";
    var W = 340, H = 210, L = 44, R = 14, T = 16, B = 34;
    var all = data.actual.concat(data.proj.slice(1));
    var n = all.length;
    var ymax = niceMax(Math.max.apply(null, all.map(function (p) { return p.value; })) * 1.05);
    function x(i) { return L + (W - L - R) * (n === 1 ? 0 : i / (n - 1)); }
    function y(v) { return T + (H - T - B) * (1 - v / ymax); }

    var svg = document.createElementNS(svgns, "svg");
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "누적 크레딧 그래프. 지금까지 " + fmtT(data.total) +
      "톤, " + data.proj[data.proj.length - 1].label + "까지 예상 " +
      fmtT(data.proj[data.proj.length - 1].value) + "톤.");

    function add(tag, attrs, parent) {
      var node = document.createElementNS(svgns, tag);
      for (var k in attrs) if (attrs.hasOwnProperty(k)) node.setAttribute(k, attrs[k]);
      (parent || svg).appendChild(node);
      return node;
    }

    [0, 0.5, 1].forEach(function (f) {
      var v = ymax * f;
      add("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), "class": "cg-grid" });
      var t = add("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", "class": "cg-axis" });
      t.textContent = fmtT(v) + "톤";
    });

    all.forEach(function (p, i) {
      if (i === 0 || i === n - 1 || p.current) {
        var t = add("text", { x: x(i), y: H - 10, "text-anchor": i === 0 ? "start" : i === n - 1 ? "end" : "middle", "class": "cg-axis" });
        t.textContent = p.label;
      }
    });

    var na = data.actual.length;
    function pathFor(points, offset) {
      return points.map(function (p, i) {
        return (i === 0 ? "M" : "L") + x(i + offset).toFixed(1) + " " + y(p.value).toFixed(1);
      }).join(" ");
    }
    add("path", { d: pathFor(data.proj, na - 1), "class": "cg-line-proj" });
    add("path", { d: pathFor(data.actual, 0), "class": "cg-line-actual" });

    var tip = $("#cg-tip");
    function point(p, i, projected) {
      var cx = x(i), cy = y(p.value);
      add("circle", { cx: cx, cy: cy, r: 5, "class": projected ? "cg-dot-proj" : "cg-dot-actual" });
      var hit = add("circle", { cx: cx, cy: cy, r: 16, "class": "cg-hit", tabindex: 0 });
      var msg = p.label + ": 누적 " + fmtT(p.value) + "톤" + (projected ? " (예상, 보장 아님)" : p.current ? " (올해, 지금까지)" : "");
      hit.setAttribute("aria-label", msg);
      function showTip() { tip.textContent = msg; }
      hit.addEventListener("click", showTip);
      hit.addEventListener("mouseenter", showTip);
      hit.addEventListener("focus", showTip);
    }
    data.actual.forEach(function (p, i) { if (i > 0) point(p, i, false); });
    data.proj.forEach(function (p, i) { if (i > 0) point(p, na - 1 + i, true); });

    var box = $("#cg-chart");
    box.innerHTML = "";
    box.appendChild(svg);
    tip.textContent = "점을 누르면 숫자가 나옵니다.";

    var table = $("#cg-table");
    table.innerHTML = "";
    var head = el("tr");
    ["연도", "누적 크레딧", "구분"].forEach(function (h) { head.appendChild(el("th", null, h)); });
    table.appendChild(head);
    data.actual.slice(1).forEach(function (p) {
      var tr = el("tr");
      tr.appendChild(el("td", null, p.label));
      tr.appendChild(el("td", null, fmtT(p.value) + "톤"));
      tr.appendChild(el("td", null, p.current ? "올해 기록" : "기록"));
      table.appendChild(tr);
    });
    data.proj.slice(1).forEach(function (p) {
      var tr = el("tr");
      tr.appendChild(el("td", null, p.label));
      tr.appendChild(el("td", null, fmtT(p.value) + "톤"));
      tr.appendChild(el("td", null, "예상"));
      table.appendChild(tr);
    });
  }

  /* ======================================================================
     WIRING
     ====================================================================== */

  function init() {
    /* Generic navigation buttons */
    document.addEventListener("click", function (e) {
      var t = e.target.closest("[data-go]");
      if (t) { e.preventDefault(); go(t.dataset.go); }
    });

    $("#btn-back").addEventListener("click", function () {
      if (history.length > 1) history.back();
      else go(fallbackScreen());
    });
    $("#btn-home").addEventListener("click", function () { go("dashboard"); });
    $("#btn-terms-back").addEventListener("click", function () {
      if (history.length > 1) history.back();
      else go(fallbackScreen());
    });
    $("#btn-reset").addEventListener("click", resetAll);

    /* --- estimator --- */
    $$("#form-estimate [data-unit]").forEach(function (button) {
      button.addEventListener("click", function () {
        setEstimatorUnit(button.dataset.unit);
      });
    });

    $("#form-estimate").addEventListener("submit", function (e) {
      e.preventDefault();
      var sizeEl = $("#est-size");
      var sizeErr = $("#est-size-err");
      var practiceErr = $("#est-practice-err");
      clearError(sizeErr);
      clearError(practiceErr);

      var size = parseFloat(sizeEl.value);
      var bad = false;
      if (!sizeEl.value) {
        showError(sizeErr, "논 면적을 넣어 주세요.");
        bad = true;
      } else if (isNaN(size) || size <= 0) {
        showError(sizeErr, "면적은 0보다 커야 합니다.");
        bad = true;
      }
      if (!estPractice) {
        showError(practiceErr, "지금 볏짚을 어떻게 하시는지 골라 주세요.");
        bad = true;
      }
      if (bad) return;

      var btn = $("#btn-estimate");
      busy(btn, true, "계산 중\u2026");
      var input = {
        farm_size: size,
        unit: estUnit,
        straw_practice: estPractice
      };

      api("/api/estimate", input)
        .then(function (data) {
          state.estimate = data;
          state.estimateInput = input;
          farmUnit = data.unit || "pyeong";
          save();
          go("estimate-result");
        })
        .catch(function (err) { showError(sizeErr, err.message); })
        .then(function () { busy(btn, false); });
    });

    /* --- signup --- */
    $("#form-signup").addEventListener("submit", function (e) {
      e.preventDefault();
      var nameEl = $("#su-name"), mobEl = $("#su-mobile");
      clearError($("#su-name-err"));
      clearError($("#su-mobile-err"));

      if (nameEl.value.trim().length < 2) {
        showError($("#su-name-err"), "성함을 입력해 주세요.");
        return;
      }
      var btn = $("#btn-send-otp");
      busy(btn, true, "보내는 중\u2026");
      api("/api/send-otp", { name: nameEl.value.trim(), mobile: mobEl.value.trim() })
        .then(function (data) {
          state.name = nameEl.value.trim();
          state.mobile = mobEl.value.trim();
          save();
          $("#otp-block").hidden = false;
          $("#su-otp").focus();
          toast(data.message);
        })
        .catch(function (err) { showError($("#su-mobile-err"), err.message); })
        .then(function () { busy(btn, false); });
    });

    $("#btn-verify-otp").addEventListener("click", function () {
      var code = $("#su-otp").value;
      clearError($("#su-otp-err"));
      var btn = $("#btn-verify-otp");
      busy(btn, true, "확인 중\u2026");
      api("/api/verify-otp", { code: code })
        .then(function () {
          state.onboarded = true;
          save();
          go("consent");
        })
        .catch(function (err) { showError($("#su-otp-err"), err.message); })
        .then(function () { busy(btn, false); });
    });

    /* --- consent --- */
    $("#consent-check").addEventListener("change", function () {
      $("#btn-consent").disabled = !this.checked;
    });
    $("#btn-consent").addEventListener("click", function () {
      state.consented = true;
      save();
      go("farm");
    });

    /* --- farm registration --- */
    $$(".tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        mapMode = tab.dataset.tab;
        $$(".tab").forEach(function (t) {
          var on = t === tab;
          t.classList.toggle("is-on", on);
          t.setAttribute("aria-selected", on ? "true" : "false");
        });
        $("#precise-panel").hidden = (mapMode !== "precise");
        if (map) setTimeout(function () { map.invalidateSize(); }, 50);
      });
    });

    $("#btn-locate").addEventListener("click", function () {
      locate($("#locate-status"), function (lat, lng, acc) {
        setMarker(lat, lng);
        $("#locate-status").textContent =
          "위치를 정했습니다 (오차 약 " + Math.round(acc) + "m). " +
          "조금 다르면 지도에서 논을 다시 눌러 주세요.";
      });
    });

    $("#btn-boundary-undo").addEventListener("click", function () {
      boundaryPoints.pop();
      drawBoundary();
      if (boundaryPoints.length === 0) updateBoundaryStatus();
    });
    $("#btn-boundary-clear").addEventListener("click", function () {
      boundaryPoints = [];
      drawBoundary();
      updateBoundaryStatus();
    });

    $("#form-farm").addEventListener("submit", function (e) {
      e.preventDefault();
      clearError($("#fm-name-err"));
      clearError($("#fm-size-err"));
      clearError($("#fm-loc-err"));

      var name = $("#fm-name").value.trim();
      var size = parseFloat($("#fm-size").value);
      var lat = parseFloat($("#fm-lat").value);
      var lng = parseFloat($("#fm-lng").value);
      var ownership = $("#fm-ownership .seg.is-on").dataset.value;

      var bad = false;
      if (name.length < 2) {
        showError($("#fm-name-err"), "논 이름을 적어 주세요.");
        bad = true;
      }
      if (!size || isNaN(size) || size <= 0) {
        showError($("#fm-size-err"), "논 면적을 넣어 주세요.");
        bad = true;
      }
      if (isNaN(lat) || isNaN(lng)) {
        showError($("#fm-loc-err"),
          "\ub17c \uc704\uce58\ub97c \uc815\ud574 \uc8fc\uc138\uc694. \uc9c0\ub3c4\ub97c \ub204\ub974\uac70\ub098 '\uc9c0\uae08 \ub0b4 \uc704\uce58\ub85c \uc815\ud558\uae30'\ub97c \ub204\ub974\uc138\uc694.");
        bad = true;
      }
      if (bad) return;

      api("/api/register-farm", {
        field_name: name,
        farm_size: size,
        unit: farmUnit,
        lat: lat,
        lng: lng,
        ownership: ownership,
        boundary: boundaryPoints
      })
        .then(function (data) {
          state.farm = data.farm;
          state.visits = [];
          ensureVisits();
          setStage(1);
          addUpdate("논을 등록했습니다. 논 번호 " + data.farm.farm_id);
          save();
          toast("논을 저장했습니다. 방문 날짜도 달력에 넣었어요.");
          go("eligibility");
        })
        .catch(function (err) { showError($("#fm-loc-err"), err.message); });
    });

    /* --- eligibility --- */
    $("#form-eligibility").addEventListener("submit", function (e) {
      e.preventDefault();
      var missing = null;
      $$("#elig-questions .err").forEach(function (n) { clearError(n); });

      ELIGIBILITY_QUESTIONS.forEach(function (q) {
        if (!eligAnswers[q.id]) {
          var node = $('#elig-questions .err[data-for="' + q.id + '"]');
          showError(node, "이 질문에 답해 주세요.");
          if (!missing) missing = node;
        }
      });
      if (missing) {
        missing.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }

      api("/api/check-eligibility", { answers: eligAnswers })
        .then(function (data) {
          state.eligibility = data;
          if (data.status !== "blocked") setStage(2);
          addUpdate("참여 확인 결과: " + data.headline);
          save();
          go("eligibility-result");
        })
        .catch(function (err) { toast(err.message); });
    });

    $("#btn-elig-continue").addEventListener("click", function () {
      if (state.eligibility && state.eligibility.status === "blocked") {
        go("dashboard");
      } else {
        go("training");
      }
    });

    /* --- training --- */
    $("#btn-train-prev").addEventListener("click", function () {
      state.trainingIndex = Math.max(0, state.trainingIndex - 1);
      save();
      drawTraining();
    });
    $("#btn-train-next").addEventListener("click", function () {
      if (state.trainingIndex >= TRAINING.length - 1) {
        state.trainingDone = true;
        setStage(3);
        addUpdate("안내를 다 읽으셨습니다.");
        save();
        toast("안내를 다 읽으셨습니다");
        go("dashboard");
        return;
      }
      state.trainingIndex += 1;
      save();
      drawTraining();
    });

    /* --- evidence: photo slots --- */
    $$(".photo-slot").forEach(function (slot) {
      var input = $("input[type=file]", slot);
      input.addEventListener("change", function () {
        var file = input.files && input.files[0];
        if (!file) return;

        if (!/^image\//.test(file.type)) {
          toast("사진 파일이 아닙니다. 사진을 골라 주세요.");
          input.value = "";
          return;
        }
        if (file.size > 8 * 1024 * 1024) {
          toast("사진이 너무 큽니다. 8MB보다 작게 해 주세요.");
          input.value = "";
          return;
        }

        var label = $(".file-btn span", slot);
        var prev = label.textContent;
        label.textContent = "올리는 중\u2026";
        slot.classList.add("is-busy");

        apiUpload(file, slot.dataset.slot)
          .then(function (data) {
            var entry = data.photo;
            entry.is_duplicate = data.is_duplicate;
            if (slot.closest('[data-screen="evidence"]')) {
              if (!state.draft) state.draft = blankDraft();
              state.draft.photos[slot.dataset.slot] = entry;
              save();
            } else {
              slot.dataset.uploadedId = entry.id;
              slot.dataset.uploaded = JSON.stringify(entry);
            }
            restorePhotoSlot(slot, entry);
            if (slot.closest('[data-screen="evidence"]')) updateEvidenceProgress();
            if (data.is_duplicate) {
              toast("전에 보낸 사진과 같은 사진입니다.");
            }
          })
          .catch(function (err) {
            toast(err.message);
            label.textContent = prev;
          })
          .then(function () {
            slot.classList.remove("is-busy");
            input.value = "";
          });
      });
    });

    ["#ev-straw", "#ev-biochar"].forEach(function (sel) {
      $(sel).addEventListener("input", function () {
        if (!state.draft) state.draft = blankDraft();
        state.draft.straw_kg = $("#ev-straw").value;
        state.draft.biochar_kg = $("#ev-biochar").value;
        updateYieldHint();
        updateEvidenceProgress();
        save();
      });
    });

    $("#btn-ev-locate").addEventListener("click", function () {
      locate($("#ev-gps-status"), function (lat, lng, acc) {
        if (!state.draft) state.draft = blankDraft();
        state.draft.gps = { lat: lat, lng: lng, accuracy: acc };
        save();
        $("#ev-gps-status").textContent =
          "위치를 기록했습니다 (오차 약 " + Math.round(acc) + "m).";
        $("#ev-gps-tick").hidden = false;
        updateEvidenceProgress();
      });
    });

    $("#btn-ev-manual-loc").addEventListener("click", function () {
      var lat = parseFloat($("#ev-lat").value);
      var lng = parseFloat($("#ev-lng").value);
      if (isNaN(lat) || isNaN(lng)) {
        toast("두 숫자를 모두 넣어 주세요.");
        return;
      }
      if (!state.draft) state.draft = blankDraft();
      state.draft.gps = { lat: lat, lng: lng, accuracy: null };
      save();
      $("#ev-gps-status").textContent =
        "직접 넣은 위치: " + lat.toFixed(4) + ", " + lng.toFixed(4);
      $("#ev-gps-tick").hidden = false;
      updateEvidenceProgress();
    });

    $("#form-evidence").addEventListener("submit", function (e) {
      e.preventDefault();
      clearError($("#ev-err"));

      var d = state.draft || blankDraft();
      var straw = parseFloat($("#ev-straw").value);
      var char = parseFloat($("#ev-biochar").value);

      if (isNaN(straw) || isNaN(char)) {
        showError($("#ev-err"), "볏짚과 숯 무게를 모두 넣어 주세요.");
        return;
      }

      var btn = $("#btn-ev-submit");
      busy(btn, true, "확인 중\u2026");

      api("/api/check-evidence", {
        photos: d.photos,
        straw_kg: straw,
        biochar_kg: char,
        gps: d.gps || {},
        farm: state.farm || {}
      })
        .then(function (data) {
          state.draft.result = data;
          state.draft.straw_kg = straw;
          state.draft.biochar_kg = char;
          save();
          go("quality");
        })
        .catch(function (err) { showError($("#ev-err"), err.message); })
        .then(function () { busy(btn, false); });
    });

    /* --- additional evidence --- */
    $("#btn-me-submit").addEventListener("click", function () {
      var slot = $('[data-screen="more-evidence"] .photo-slot');
      clearError($("#me-err"));
      if (!slot.dataset.uploadedId) {
        showError($("#me-err"), "검증기관이 요청한 사진을 올려 주세요.");
        return;
      }
      state.moreInfoDone = true;
      state.verifyStep = VERIFY_STEPS.length - 1;
      addUpdate("추가 사진을 검증기관에 보냈습니다.");
      save();
      toast("검증기관에 보냈습니다");
      go("verification");
    });

    /* --- issued --- */
    $("#btn-iss-continue").addEventListener("click", function () {
      state.saleStep = Math.max(state.saleStep, 1);
      save();
      go("sale");
    });

    /* --- payment --- */
    $("#btn-next-season").addEventListener("click", function () {
      if (state.season) {
        state.history.push({ season: state.seasonNumber, credits: state.season.credits_now });
      }
      state.seasonNumber += 1;
      state.visits = [];
      state.stage = 3;
      state.batches = [];
      state.draft = blankDraft();
      state.verifyStep = 0;
      state.saleStep = 0;
      state.moreInfoDone = false;
      state.season = null;
      state.advance = null;
      addUpdate(seasonYear(state.seasonNumber) + "년 농사에 참여했습니다.");
      state.farm.registered_at = new Date().toISOString();
      ensureVisits();
      save();
      toast("내년에도 함께합니다");
      go("dashboard");
    });

    /* --- advance modal --- */
    $("#btn-advance-open").addEventListener("click", openAdvance);
    $("#adv-amount").addEventListener("input", updateAdvanceSummary);
    $("#btn-adv-confirm").addEventListener("click", confirmAdvance);
    $("#btn-adv-cancel").addEventListener("click", function () {
      $("#advance-modal").hidden = true;
    });
    $("#advance-modal").addEventListener("click", function (e) {
      if (e.target === this) this.hidden = true;
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (!$("#advance-modal").hidden) $("#advance-modal").hidden = true;
      if (!$("#chat").hidden) closeChat();
    });

    /* --- accessibility bar --- */
    applyPrefs();
    $("#btn-bigtext").addEventListener("click", function () {
      prefs.big = !prefs.big;
      savePrefs();
      applyPrefs();
      if (currentScreen === "dashboard") renderCreditGraph();
      toast(prefs.big ? "글씨를 크게 했습니다" : "글씨를 보통으로 했습니다");
    });
    $("#btn-speak").addEventListener("click", function () {
      prefs.speak = !prefs.speak;
      savePrefs();
      applyPrefs();
      if (prefs.speak) {
        speakScreen();
      } else {
        stopSpeaking();
        toast("소리 안내를 껐습니다");
      }
    });
    if (speechSupported()) {
      pickVoice();
      window.speechSynthesis.onvoiceschanged = pickVoice;
    }

    /* --- chatbot --- */
    $("#btn-chat-open").addEventListener("click", openChat);
    $("#btn-chat-close").addEventListener("click", closeChat);
    $("#chat").addEventListener("click", function (e) {
      if (e.target === this) closeChat();
    });
    $("#chat-form").addEventListener("submit", function (e) {
      e.preventDefault();
      sendChat($("#chat-input").value);
    });
    if (Recognition) {
      $("#btn-chat-mic").hidden = false;
      $("#btn-chat-mic").addEventListener("click", listenOnce);
    }

    /* --- calendar --- */
    $("#cal-prev").addEventListener("click", function () {
      calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1);
      drawCalendar();
    });
    $("#cal-next").addEventListener("click", function () {
      calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1);
      drawCalendar();
    });

    ensureVisits();

    /* --- routing --- */
    window.addEventListener("hashchange", route);

    if (!location.hash) {
      go(state.farm ? "dashboard" : "landing", true);
    }
    route();

    /* Map is only built once, the first time the farm screen is shown. */
    var mapReady = false;
    var origShow = show;
    window.addEventListener("hashchange", function () {
      if (currentScreen === "farm" && !mapReady) {
        mapReady = true;
        setTimeout(function () {
          initMap();
          if (map) map.invalidateSize();
        }, 60);
      } else if (currentScreen === "farm" && map) {
        setTimeout(function () { map.invalidateSize(); }, 60);
      }
    });
    if (currentScreen === "farm") {
      mapReady = true;
      setTimeout(initMap, 60);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
