// 계층: 입력 수신 + 화면. 친구 목록·요청·친구 단어장 보기. 서버 호출은 js/authApi.js 만 한다.
//
// 왜 링크 공유가 아니라 친구인가: 예전 `#w=` 링크는 **보낸 순간의 복사본**이라, 그 뒤에 담은
// 단어가 상대에게 안 갔다. 둘이 같이 외우는 앱에서 그건 한 번 쓰고 끝나는 기능이다.
// 친구로 이어 두면 서로의 단어장이 계속 보인다.
//
// 왜 수락을 받나: 링크는 어디로든 퍼진다. 링크를 여는 것만으로 이어지면 내 단어장과 별명이
// 링크를 주운 사람에게 보인다. 게임의 친구 추가와 같은 순서 — 요청을 보내고, 받은 사람이 수락한다.
//
// ⚠️ 알림(푸시)은 아직 없다. PWA 는 출시 전 테스트용이라 요청이 와도 상대가 앱을 열어야 안다.
//    Play 출시(5b) 때 붙일 자리다 — 그때까지는 친구 탭의 빨간 점이 알림 노릇을 한다.
if (typeof document !== "undefined") {
  let ENSURING = null;             // 코드 생성 요청이 도는 중이면 그것 하나를 나눠 쓴다
  const CODE_KEY = "shh-invite";   // 내 초대 코드. 링크를 만들 때마다 서버를 부르지 않으려고 둔다.

  let VIEW = "mine";               // 단어장 화면의 갈래: mine | friends
  let DATA = null;                 // 마지막으로 받은 {code, friends, in, out}
  let LOAD = null;                 // 진행 중인 목록 GET. 없으면 아무도 안 물어보는 중이다
  let ERROR = "";                  // 마지막 실패 이유(사람이 읽는 문장). 비어 있으면 실패한 적 없다

  const el = (id) => document.getElementById(id);

  // ── 갈래 전환 ──
  // 화면(data-screen)을 새로 만들지 않은 이유: 둘 다 "단어장"이고 하단 탭도 하나다.
  // 화면을 가르면 탭이 어디를 가리켜야 하는지가 애매해진다.
  const lockShare = () => { el("share-btn").hidden = !authToken() || accountDown() || buildStale(); };
  function applyView() {
    const friends = VIEW === "friends";
    el("wordbook").hidden = friends;
    el("book-actions").hidden = friends;
    el("friends").hidden = !friends;
    // 계정 기능이 닫혀 있으면 **초대 링크 버튼을 숨긴다.** 이 버튼은 index.html 에 정적으로
    // 있어서 계정 상태와 무관하게 늘 보였다 — 누르면 초대 코드 회전(쓰기)이 필요한데 그건
    // 503 이다. 「되는 것처럼 보이는 버튼」을 남기지 않는다(2026-08-23 실브라우저에서 발견).
    // ⚠️ `book-actions` 를 통째로 숨기지 않는다 — 「비우기」는 계정 없이도 되는 동작이다.
    // ⚠️ **로그인 표시가 없을 때도 숨긴다**(2026-08-23). 전에는 `accountDown()` 하나만 봐서
    //    **로그인한 적 없는 사람에게도** 이 버튼이 보였고, 401 로 세션이 죽은 직후에도
    //    (그때 계정 계층은 "ok" 다 — 서버가 대답은 했으니까) 그대로 남아 있었다.
    //    조건은 js/auth.js 의 `accountReady()` 와 같다: **표시가 있고 서버가 열려 있을 때만.**
    //    ⚠️ **세대 대조도 같은 조건이다**(2026-08-26). 옛 화면이 새 서버에 초대 코드 생성을
    //       보내면 계약이 안 맞는다 — 판정은 `js/authApi.js` 가 소유하고 여기서는 읽기만 한다.
    lockShare();
    for (const b of document.querySelectorAll(".seg[data-book]")) {
      const on = b.dataset.book === VIEW;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    if (friends) renderFriends();
  }

  for (const b of document.querySelectorAll(".seg[data-book]")) {
    b.addEventListener("click", () => { VIEW = b.dataset.book; applyView(); });
  }

  // 계정 기능이 닫히거나 돌아오면 그 자리에서 갈래를 다시 그린다 — 되돌아올 수 있어야 한다.
  // ⚠️ **다른 화면에 있으면 갈래는 건드리지 않는다.** 숨겨 둔 `#wordbook` 이 켜져 화면을 반씩 나눠 갖는다 —
  //    홈의 오늘의 수어 카드가 가운데서 잘리던 까닭이다(2026-12-31). 단어장을 열 때 아래가 다시 부른다.
  //    초대 단추를 잠그는 일은 어느 화면에서든 그 자리에서 한다.
  let away = false;
  onAccountState(() => (away ? lockShare() : applyView()));

  // 단어장 화면을 다시 열 때마다 갈래를 되살린다. app.js 의 go() 가 renderWordbook 을 부르면서
  // #wordbook 을 채우는데, 친구 갈래에 있었다면 그게 다시 보이면 안 된다.
  // 단어장 화면에서만 다시 부른다. 화면이 바뀔 때마다 부르면 탭을 누를 때마다 서버를 때린다.
  onScreenShown((name) => {
    away = name !== "book";
    if (away) return;
    applyView();
    if (authToken()) refreshBadge();
  });

  // ── 받은 요청 표시 ──
  // 푸시가 없는 동안 이게 유일한 알림이다. 숫자를 안 쓰고 점만 찍는다 — 몇 개인지는
  // 들어가면 바로 보이고, 탭 안에 숫자를 넣으면 글자가 두 줄이 된다.
  //
  // **두 곳에 찍는다.** 전에는 「우리」 화면 안의 세그먼트에만 있어서, 요청이 와도 홈에서는
  // 아무것도 안 보였다 — 이미 알고 들어간 사람만 보는 알림이라 알림이 아니었다.
  // 하단 탭의 점이 "들어가 볼 이유"를 만들고, 안쪽 점이 "어느 갈래인지"를 가리킨다.
  const showBadge = (n) => {
    for (const id of ["fr-badge", "fr-tab-badge"]) {
      const b = el(id);
      if (b) b.hidden = !n;
    }
  };

  // ── 목록을 받아오는 자리는 여기 하나다 ──
  // 왜 하나로 모았나: 예전엔 renderFriends 와 refreshBadge 가 **따로** 물어봤다. 그래서
  //   ① 화면에 들어갈 때마다 GET 이 두 번 나갔고
  //   ② 실패 처리도 두 곳에 따로 있었다 — renderFriends 쪽은 `if (d)` 하나뿐이라
  //      실패하면 `불러오는 중이에요…` 가 **영원히** 남았다(사용자가 실제로 본 화면).
  // 이제 둘 다 이 함수를 부르고, 도는 중이면 **같은 요청 하나를 나눠 쓴다**.
  //
  // 이 함수는 **절대 throw 하지 않고 반드시 끝난다.** 끝나면 셋 중 하나다:
  // DATA 가 새 목록이거나 · ERROR 에 이유가 있거나 · 401 이라 로그인 화면으로 돌아갔거나.
  function loadFriends() {
    if (LOAD) return LOAD;
    LOAD = apiFriends().then((r) => {
      // 401 은 세션이 죽은 것이다. 여기서 재시도를 권하면 눌러도 같은 401 만 온다 —
      // 할 일은 로그인이다. request() 가 이미 로그인 표시와 계정별 값을 지웠으므로
      // 손에 든 목록도 같이 버린다(앞 계정 친구가 다음 사람 화면에 남으면 안 된다).
      if (r.status === 401) { DATA = null; ERROR = ""; return; }
      if (!r.ok) { ERROR = failWhy(r); return; }
      // 2xx 라도 **모양이 다르면 목록이 아니다.** 여기서 안 막으면 화면을 그리다 도중에
      // 예외가 나고, 그러면 로딩 문구가 지워지지도 채워지지도 않은 채 남는다.
      if (!isList(r.data)) { ERROR = "친구 목록을 불러오지 못했어요."; return; }
      DATA = r.data; ERROR = "";
      // 코드가 없으면 **적어 둘 것도 없다.** 지우는 이유: 회전이나 계정 전환 뒤에 남은
      // 옛 값이 있으면 그 죽은 코드로 링크를 만들게 된다.
      if (typeof r.data.code === "string") localStorage.setItem(CODE_KEY, r.data.code);
      else localStorage.removeItem(CODE_KEY);
    })
      // then 안에서 난 예외(localStorage 가 꽉 찼다 등)도 여기서 받는다.
      // **어떤 이유로도 로딩이 안 끝나는 길을 남기지 않는다.**
      .catch(() => { ERROR = "친구 목록을 불러오지 못했어요."; })
      .finally(() => { LOAD = null; });
    return LOAD;
  }

  // 서버가 준 것이 정말 목록인가. 화면이 실제로 읽는 네 자리만 본다.
  const isList = (d) => !!d && typeof d === "object" && !Array.isArray(d)
    // ⚠️ **`null` 이 정상이다**(2026-08-25 · 위협 68). 서버는 코드가 없으면 만들지 않고
    //    `null` 을 준다 — 여기서 문자열로 단정하면 코드가 없는 새 계정의 목록이 통째로
    //    「불러오지 못했어요」가 된다.
    && (typeof d.code === "string" || d.code === null)
    && Array.isArray(d.friends) && Array.isArray(d.in) && Array.isArray(d.out);

  // 원인이 다르면 사용자가 할 일도 다르다. 다만 **왜 막혔는지까지는 말하지 않는다** —
  // 사용자가 고칠 수 없는 정보고, 서버 사정을 화면에 옮겨 적을 이유도 없다.
  const failWhy = (r) => r.kind === "network" || r.kind === "timeout"
    ? "연결이 안 돼요. 잠시 뒤 다시 시도해주세요."
    : r.kind === "rate_limited" ? "요청이 많아요. 잠시 뒤 다시 시도해주세요."
    : "친구 목록을 불러오지 못했어요.";

  async function refreshBadge() {
    await loadFriends();
    if (DATA) showBadge(DATA.in.length);   // 못 받아왔으면 손에 든 목록을 그대로 둔다
  }

  // ── 초대 링크 ──
  // app.js 의 공유 버튼이 이걸 부른다. 빈 값을 돌려주면 app.js 는 조용히 멈춘다 —
  // 이유는 여기서 이미 말했으므로 두 번 말하지 않는다.
  onInviteLink(async () => {
    if (!authToken()) { toast("친구를 추가하려면 로그인이 필요해요"); GO("me"); return ""; }
    let code = localStorage.getItem(CODE_KEY);
    if (!code) {
      await loadFriends();   // 목록을 받는 자리는 하나다 — 여기서도 같은 검증·같은 요청을 쓴다
      code = localStorage.getItem(CODE_KEY);
    }
    if (!code) {
      // ⚠️ **여기가 코드를 만드는 유일한 자리다**(2026-08-25 · 위협 68). 예전에는 목록
      //    조회가 없으면 만들어 줬는데, 그건 GET 하나가 주 D1 에 INSERT 를 내는 길이었고
      //    CSRF 검사도 안 지났다. 이제 사용자가 「초대 링크」를 누른 이 순간에만 만든다.
      //    ⛔ **회전(`apiRotateCode`)을 부르지 않는다** — 그건 이미 보낸 링크를 죽인다.
      if (ENSURING) return ENSURING;                 // 연타를 요청 하나로 모은다
      ENSURING = apiEnsureCode().then((r) => {
        if (!r.ok || typeof r.data?.code !== "string") {
          toast(r.data?.error || failWhy(r));
          return "";
        }
        localStorage.setItem(CODE_KEY, r.data.code);
        if (DATA) DATA.code = r.data.code;           // 손에 든 목록도 같이 고친다
        return location.origin + location.pathname + "#f=" + r.data.code;
      }).finally(() => { ENSURING = null; });
      return ENSURING;
    }
    return location.origin + location.pathname + "#f=" + code;
  });

  // ── 링크를 받은 쪽 ──
  // app.js 의 mergeFromHash 는 `w=` 가 없으면 해시를 안 건드리므로 여기까지 살아서 온다.
  async function takeInvite() {
    const m = location.hash.match(/[#&]f=([A-Za-z0-9]+)/);
    if (!m) return;
    if (!authToken()) {
      // 해시를 **지우지 않는다.** 로그인하고 돌아와서 이어서 처리해야 한다(auth.js 의 shh-back 과 같은 이유).
      toast("친구를 추가하려면 로그인이 필요해요");
      return;
    }
    history.replaceState(history.state, "", location.pathname + location.search); // 새로고침마다 다시 보내지 않게
    const res = await apiAddFriend(m[1]);
    // 서버가 왜 안 됐는지 말해 줬으면 그 말을 그대로 쓴다(이미 친구다·없는 코드다 등).
    if (!res.ok) return toast(res.data?.error || (res.kind === "network" || res.kind === "timeout"
      ? "연결이 안 돼요. 잠시 뒤 다시 열어주세요" : "친구 추가에 실패했어요"));
    const r = res.data;
    const who = r.friend?.name ? `${r.friend.name}님` : "상대방";
    toast(r.state === "ok" ? `${who}과 친구가 됐어요!` : `${who}에게 친구 요청을 보냈어요`);
    // 방금 만든 상태를 목록에 직접 반영한다. 서버 응답을 그 자리에서 화면에 얹으면
    // 불필요한 재조회가 없어지고, "요청을 보냈다"고 말한 직후 목록이 잠깐 비었다가
    // 채워지는 되돌림도 안 생긴다. 무엇이 바뀌었는지는 응답이 이미 말해 줬다.
    if (DATA && r.friend) {
      const where = r.state === "ok" ? "friends" : "out";
      if (!DATA[where].some((x) => x.uid === r.friend.uid)) DATA = { ...DATA, [where]: [...DATA[where], r.friend] };
    } else {
      DATA = null; ERROR = "";   // 아직 목록을 받은 적이 없으면 renderFriends 가 받아온다
    }
    VIEW = "friends";
    GO("book");
  }

  // ── 친구 목록 화면 ──
  function renderFriends() {
    // 늦게 온 응답이 **지금 보고 있는 화면을 덮지 않게** 한다. 목록을 기다리는 동안
    // 사용자가 내 단어장으로 옮겨갈 수 있는데, 그때 그리면 남의 화면에 글씨를 쓰는 셈이다.
    if (VIEW !== "friends") return;
    const box = el("friends");
    box.innerHTML = "";
    if (!authToken()) {
      box.innerHTML = '<p class="hint">로그인하면 친구를 추가할 수 있어요.<br>친구와 서로의 단어장을 볼 수 있게 돼요.</p>';
      return;
    }
    // 계정 기능이 닫혀 있으면 **손에 든 목록을 버린다.** 같은 실행 중에 이미 받아 둔 친구·초대
    // 코드가 화면에 남으면, 수락·회전·단어장 열기 같은 동작이 전부 503 인데도 눌러진다 —
    // 「되는 것처럼 보이는 화면」이 정확히 이 저장소가 P0 로 닫았던 결함의 모양이다(2026-08-23).
    if (accountDown()) {
      DATA = null; ERROR = "";
      box.innerHTML = '<p class="hint">계정 기능을 점검 중이에요. 사전과 연습은 그대로 쓸 수 있어요.</p>';
      return;
    }
    if (!DATA) {
      // 실패했으면 **왜 안 됐는지와 다음에 할 일**을 같이 준다. 예전엔 실패해도 로딩 문구가
      // 그대로 남아, 사용자는 끝나지 않는 화면 앞에서 앱을 껐다 켜는 것 말고 할 게 없었다.
      if (ERROR) {
        const p = document.createElement("p");
        p.className = "hint"; p.textContent = ERROR;
        box.appendChild(p);
        const again = document.createElement("button");
        again.className = "btn-primary"; again.type = "button";
        again.textContent = "다시 시도";
        again.addEventListener("click", () => { ERROR = ""; renderFriends(); });
        box.appendChild(again);
        return;
      }
      box.innerHTML = '<p class="hint">불러오는 중이에요…</p>';
      // loadFriends 는 throw 하지 않고 반드시 끝나므로, 이 renderFriends 는 반드시 다시 돈다.
      loadFriends().then(renderFriends);
      return;
    }

    // 받은 요청이 맨 위. 사용자가 해야 할 일이 있는 자리를 먼저 보여준다.
    // 안내문을 같이 둔다 — 별명은 선택이라 대부분 비어 있고, 그러면 화면에 "이름 없는 사람이
    // 수락을 기다린다"만 남는다. 이게 연인인지 링크를 주운 사람인지 가릴 단서가 하나도 없다.
    // 서버가 더 알려줄 수 있는 것도 없다(우리가 아는 건 초대 코드를 열었다는 사실뿐이다).
    // 그래서 **아는 사실을 그대로** 적는다: 내 초대 링크를 연 사람이다.
    if (DATA.in.length) box.appendChild(section("나에게 온 친구 요청", DATA.in, "in",
      "내 초대 링크를 연 사람이에요. 수락하면 서로의 단어장이 보여요 — 링크를 보낸 상대가 맞는지 확인하고 수락해주세요."));
    if (DATA.friends.length) box.appendChild(section("내 친구", DATA.friends, "ok"));
    else if (!DATA.in.length) {
      const p = document.createElement("p");
      p.className = "hint";
      p.innerHTML = "아직 친구가 없어요.<br><b>친구 초대 링크 보내기</b>로 링크를 보내면,<br>상대가 열고 내가 수락하면 이어져요.";
      box.appendChild(p);
    }
    if (DATA.out.length) box.appendChild(section("보낸 요청 (수락 기다리는 중)", DATA.out, "out"));
    // 별명 신고 경로([R-NICK-1]). 금칙어 목록은 언제나 늦어서, 남의 별명이 보이는 이 화면에 둔다.
    // 받은 뒤 할 일은 docs/OPS_RUNBOOK.md 「별명 신고를 받았을 때」에 있다.
    if (DATA.in.length || DATA.friends.length || DATA.out.length) {
      const report = document.createElement("p");
      report.className = "hint";
      report.innerHTML = '불쾌한 별명은 <a href="mailto:privacy@withshhh.com">privacy@withshhh.com</a>으로 알려 주세요.';
      box.appendChild(report);
    }

    const invite = document.createElement("button");
    invite.className = "btn-primary"; invite.type = "button";
    invite.textContent = "친구 초대 링크 보내기";
    invite.addEventListener("click", () => el("share-btn").click()); // 만드는 자리는 한 곳(app.js)
    box.appendChild(invite);

    // 링크는 어디로든 퍼진다. 퍼진 걸 되돌릴 방법이 없으면 초대 코드는 한 번 새는 순간
    // 영영 요청을 받는 주소가 된다. 만료를 자동으로 걸지 않은 이유는 그러면 멀쩡한 링크까지
    // 조용히 끊기기 때문이다 — **언제 죽일지는 사람이 정한다.**
    const rotate = document.createElement("button");
    rotate.className = "btn-ghost"; rotate.type = "button";
    rotate.textContent = "초대 링크 새로 만들기";
    // ⚠️ **여기 잠금이 특히 중요하다.** 회전은 누를 때마다 새 코드를 만들고 옛 코드를 죽인다.
    //    두 번 누르면 두 번째가 첫 번째를 죽이는데, 응답이 뒤집혀 도착하면 화면과 저장소에는
    //    **이미 죽은 코드**가 남는다 — 그 링크를 보낸 상대는 "없는 코드"만 본다.
    rotate.addEventListener("click", async () => {
      if (rotate.disabled) return;
      if (!confirm("새 링크를 만들면 전에 보낸 링크는 못 쓰게 돼요.\n이미 친구가 된 사람은 그대로예요. 계속할까요?")) return;
      rotate.disabled = true;
      const r = await apiRotateCode();
      rotate.disabled = false;
      // 서버가 왜 안 됐는지 말해 줬으면 그 말을 그대로 쓴다. 회전에는 자기 한도(분당 5회)가
      // 있어서 429 가 올 수 있는데, 그때 "연결이 안 돼요"라고 하면 사용자는 와이파이를
      // 확인하러 간다 — 원인이 다르면 할 일도 다르다(여기서 할 일은 잠깐 기다리는 것뿐이다).
      if (!r.ok || !r.data?.code) {
        toast(r.data?.error || "연결이 안 돼요. 잠시 뒤 다시 눌러주세요");
        return;
      }
      localStorage.setItem(CODE_KEY, r.data.code);
      if (DATA) DATA.code = r.data.code;   // 손에 든 목록을 고친다 — 재조회 없이 새 코드가 바로 보인다
      toast("새 초대 링크를 만들었어요");
    });
    box.appendChild(rotate);
  }

  function section(title, list, kind, note) {
    const wrap = document.createElement("div");
    const h = document.createElement("p");
    h.className = "list-head"; h.textContent = title;
    wrap.appendChild(h);
    if (note) {
      const p = document.createElement("p");
      p.className = "hint"; p.textContent = note;
      wrap.appendChild(p);
    }
    const box = document.createElement("div");
    box.className = "list";
    for (const f of list) box.appendChild(friendRow(f, kind));
    wrap.appendChild(box);
    return wrap;
  }

  function friendRow(f, kind) {
    const row = document.createElement("div");
    row.className = "list-row friend";
    const l = document.createElement("span");
    l.className = "l";
    // 별명은 사용자가 짓는 값이라 안 지은 사람이 있다. 그때 빈칸을 두면 누구인지 알 수가 없다.
    // 아직 수락 전인 사람을 "친구"라 부르지 않는다 — 이미 이어진 것처럼 읽혀서 수락을 재촉한다.
    l.textContent = f.name || (kind === "ok" ? "이름 없는 친구" : "별명을 안 지은 사람");
    // 수락된 친구만 단어 개수를 보여준다. 요청 단계에서 개수를 보여주면 아직 남인데 정보가 샌다.
    if (kind === "ok") {
      const s = document.createElement("small");
      s.textContent = ` 손짓 ${f.count}개`;
      l.appendChild(s);
    }
    row.appendChild(l);

    const act = document.createElement("span");
    act.className = "v row-act";
    // 처리기에 **자기 버튼을 넘긴다** — 요청이 도는 동안 그 버튼을 잠그기 위해서다.
    const btn = (text, cls, fn) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "chip " + cls; b.textContent = text;
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(b); });
      act.appendChild(b);
    };
    // 서버를 다시 부르지 않고 **손에 든 목록을 그 자리에서 고친다.**
    // 서버가 2xx 로 대답한 뒤에만 부르므로 무엇이 바뀌었는지는 우리가 이미 아는 값이고,
    // 재조회를 한 번 아끼면서 "수락했는데 목록이 잠깐 그대로"인 구간도 없앤다.
    // (실패는 이 함수에 오지 않는다 — 부르는 쪽이 응답을 먼저 가른다.)
    const move = (to) => {
      DATA = { ...DATA, friends: DATA.friends.filter((x) => x.uid !== f.uid),
               in: DATA.in.filter((x) => x.uid !== f.uid), out: DATA.out.filter((x) => x.uid !== f.uid) };
      if (to) DATA[to] = [...DATA[to], f];
      showBadge(DATA.in.length);
      renderFriends();
    };

    // 거절 · 요청 취소 · 친구 끊기는 서버에서 **같은 한 가지**다(이 연결을 지운다).
    //
    // ⚠️ **서버가 확인해 준 뒤에만 목록에서 지운다.** 예전엔 결과를 안 보고 행부터 지워서,
    //    500 이나 오프라인일 때 사용자는 "끊었다"고 믿는데 관계는 서버에 그대로 남았다 —
    //    상대에겐 내 단어장이 계속 보인다. privacy.html 의 "끊는 즉시 사라진다"와 어긋난다.
    //
    // 404 는 예외다. 서버는 지운 행이 0개일 때 404 를 내는데, 그건 "이미 그런 관계가 없다"는
    // 뜻이라 **사용자가 원한 결과가 이미 이뤄진 것**이다. 이걸 실패로 묶으면 이미 사라진
    // 관계의 유령 행을 화면에서 영영 못 지운다.
    const withdraw = async (b) => {
      if (b.disabled) return;   // 도는 동안 또 누르면 두 번째 요청은 404 를 받는다
      b.disabled = true;
      const r = await apiRemoveFriend(f.uid);
      if (r.ok || r.status === 404) return move(null);
      b.disabled = false;
      toast(r.kind === "network" ? "연결이 안 돼요. 잠시 뒤 다시 눌러주세요"
        : "지금은 처리하지 못했어요. 잠시 뒤 다시 눌러주세요");
    };

    if (kind === "in") {
      // 철회와 **같은 이유로** 잠근다: 도는 동안 또 누르면 두 번째 요청은 이미 맺어진 관계를
      // 다시 수락하려 들고, 서버는 그걸 "없는 요청"이라 404 로 답한다 —
      // 사용자는 방금 성공한 일에 대해 실패 문구를 본다.
      btn("수락", "ok", async (b) => {
        if (b.disabled) return;
        b.disabled = true;
        const res = await apiAcceptFriend(f.uid);
        if (!res.ok) {
          b.disabled = false;
          return toast(res.data?.error || (res.kind === "network" || res.kind === "timeout"
            ? "연결이 안 돼요. 잠시 뒤 다시 눌러주세요" : "수락하지 못했어요"));
        }
        // 개수는 서버가 방금 준 값으로 채운다 — 요청 단계에선 안 받아 온 값이라 0 으로 남는다.
        f.count = res.data.friend?.count ?? 0;
        toast(`${f.name || "친구"}님과 친구가 됐어요!`);
        move("friends");
      });
      btn("거절", "no", withdraw);
    } else if (kind === "out") {
      btn("취소", "no", withdraw);
    } else {
      btn("단어장 보기", "ok", () => openFriendBook(f));
      btn("끊기", "no", (b) => {
        if (!confirm(`${f.name || "이 친구"}와 친구를 끊어요.\n서로의 단어장이 안 보이게 됩니다. 계속할까요?`)) return;
        withdraw(b);
      });
    }
    row.appendChild(act);
    return row;
  }

  // ── 친구 단어장 팝업 ──
  // 담는 버튼은 두지 않았다. 사용자가 이번엔 **보기만** 하기로 정했고, 담기까지 두면
  // 무료 벽·프로 상태가 남의 단어장 화면에서 또 갈라진다(문구가 두 곳으로 늘어난다).
  const dlg = el("fr-book");
  // 닫으면 기다리던 응답도 버린다 — 닫힌 창에 글씨를 쓰면 다음에 열 때 옛 사람의 단어장이 먼저 보인다.
  el("fr-book-close").addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => { openFor = null; });
  dlg.addEventListener("click", (e) => {             // 바깥(어두운 자리)을 누르면 닫는다. 창의 여백은 바깥이 아니다
    const r = dlg.getBoundingClientRect();
    if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close();
  });

  // 지금 열려 있는 친구. 응답이 돌아왔을 때 **아직 그 사람을 보고 있는지** 가리는 표다.
  // 없으면 A 를 열고 B 를 연 뒤 A 의 응답이 늦게 도착했을 때, B 의 제목 아래에 A 의 단어장이
  // 그려진다 — 화면이 남의 단어장을 남의 이름으로 보여주는 셈이다.
  let openFor = null;

  async function openFriendBook(f) {
    openFor = f.uid;
    el("fr-book-title").textContent = `${f.name || "이 친구"}님의 단어장이에요!`;
    const body = el("fr-book-body");
    body.innerHTML = '<p class="hint">불러오는 중이에요…</p>';
    dlg.showModal();
    const res = await apiFriendBook(f.uid);
    if (openFor !== f.uid) return;   // 그 사이 다른 친구를 열었다 — 이 답은 이제 남의 화면이다
    body.innerHTML = "";
    if (!res.ok) { body.innerHTML = '<p class="hint">단어장을 불러오지 못했어요.</p>'; return; }
    const r = res.data;
    if (!r.words.length) { body.innerHTML = '<p class="hint">아직 담은 단어가 없어요.</p>'; return; }

    for (const w of r.words) {
      // 사전에서 다시 펼친다. 서버가 들고 있는 건 단어 문자열뿐이고, 뜻과 그림은 여기서 찾는다 —
      // 내 단어장과 **같은 규칙**이라야 두 화면이 다른 걸 보여주지 않는다.
      const it = bookItem(w);
      if (!it) continue;
      const cards = it.entries.map((x, n) => x && card(
        (it.parts.length > 1 ? "①②③④⑤"[n] + " " : "") + it.labels[n],
        namedFingers(x.description), entryFrames(x), "", meaningOf(x, it.labels[n]))).filter(Boolean);
      if (!cards.length) continue;
      // 합성은 부품 카드가 여러 장이라, 이름을 안 붙이면 **친구가 담은 말이 화면에서 사라진다**
      // (내 단어장은 항목 이름을 보여주는데 여기만 안 보여주면 두 화면이 어긋난다).
      if (it.parts.length > 1) {
        const h = document.createElement("p");
        h.className = "list-head";
        h.textContent = `${it.label} — 손짓 ${it.parts.length}개`;
        body.appendChild(h);
      }
      body.appendChild(cardRow(cards));
    }
    if (!body.children.length) body.innerHTML = '<p class="hint">사전에서 찾을 수 있는 단어가 없어요.</p>';
  }

  // 앱이 서고 사전이 다 읽힌 뒤에 시작한다 — openFriendBook 이 bookItem 을 쓰고,
  // takeInvite 가 화면을 옮기므로 화면 전환이 준비된 뒤여야 한다.
  onAppReady(async () => {
    if (authToken()) await refreshBadge();
    await takeInvite();
  });
  // 앱을 열어둔 채 초대 링크를 누르면 해시만 바뀌고 리로드가 안 된다(#w= 와 같은 함정).
  addEventListener("hashchange", takeInvite);
}
