// Rebuilt from the three supplied upload / revenue / authorization DOMs.
// No official scripts, artwork, identifiers, real tracks or remote resources.
// The album picker, lyric dialog and conditional AI tools are synthetic.
export function renderAlbumFixture({ albums, coverFailures, polishFailures, wrongReceipt, activityCount, toolSelect, earningsSize, inlineControls, creditMode, inlineAlbum, siblingTool, dismissFirstAdd }) {
  const main = document.querySelector(".mcc-page-layout-content");
  const one = (css, root = document) => root.querySelector(css);
  const all = (css, root = document) => [...root.querySelectorAll(css)];
  const el = (tag, cls, body) => {
    const item = document.createElement(tag);
    item.className = cls;
    item.innerHTML = body;
    return item;
  };
  const delayed = fn => setTimeout(fn, 90);
  const audit = window.audit = {
    albums: [], covers: [], uploadSets: [], recognized: [], saved: [], polish: [], next: [],
    forbidden: [], selectedAlbum: "",
  };
  function mount(fragment) {
    main.innerHTML = '<div class="ant-spin ant-spin-spinning">加载中</div>';
    const steps = el("div", "header--2CAc", "");
    for (const [index, stage] of ["上传作品", "收益设置", "签约授权"].entries()) {
      const step = el("div", "stepItem--1K0x", "<p>" + stage + "</p>");
      one("p", step).className = "stepText--3Iv04" + (index === audit.next.length ? " active--2l98" : "");
      steps.append(step);
    }
    delayed(() => main.replaceChildren(steps,fragment));
  }
  const radio = (key, title, choices, selected = choices[0]) => row(key, title,
    '<div class="ant-radio-group ant-radio-group-outline">' + choices.map((choice, index) => {
      const checked = choice === selected;
      return '<label class="ant-radio-wrapper' + (checked ? ' ant-radio-wrapper-checked' : '') + '">' +
        '<span class="ant-radio' + (checked ? ' ant-radio-checked' : '') + '">' +
        '<input type="radio" name="' + key + '" value="' + index + '" class="ant-radio-input"' +
        (checked ? ' checked' : '') + '><span class="ant-radio-inner"></span></span><span>' + choice + '</span></label>';
    }).join("") + '</div>');
  function row(key, title, content) {
    return '<div data-schemaform-field="' + key + '" data-ne2e-name="' + key + '" class="ant-row formItemWrapper--1ALJ5">' +
      '<div class="ant-col ant-col-3 labelSection--DBG4G">' + title + '</div><div class="ant-col ant-col-15">' +
      '<div class="formContentWrapper--1xHu_"><div class="formContent--p222U">' + content + '</div></div></div></div>';
  }
  document.addEventListener("change", event => {
    const group = event.target.closest(".ant-radio-group");
    if (siblingTool && event.target.name === "aiTool" && event.target.value === "其他") {
      delayed(() => event.target.parentElement.insertAdjacentHTML("afterend",'<input type="text" placeholder="请输入其他AI工具名称">'));
    }
    if (!group) return;
    if (event.target.name === "aiTag" && event.target.checked && event.target.closest("label").innerText.trim() === "是") {
      const aiRow = group.closest("[data-schemaform-field]");
      const tools = toolSelect
        ? row("aiTool", "AI工具", '<select name="aiTool"><option>请选择</option><option>Suno AI</option></select>')
        : radio("aiTool", "AI工具", ["Suno AI","其他"], "Suno AI");
      if (siblingTool) {
        delayed(() => aiRow.insertAdjacentHTML("beforeend",
          '<div class="aiSongSwitch--mock"><div class="ant-select"><select name="aiTool"><option>请选择AI生成工具</option><option>其他</option></select></div></div>'));
      } else if (inlineControls) {
        delayed(() => aiRow.insertAdjacentHTML("beforeend",
          '<div class="ant-select"><select name="aiTool"><option>请选择AI生成工具</option><option>Suno AI</option></select></div>'));
      } else delayed(() => aiRow.insertAdjacentHTML("afterend", tools));
    }
    if (event.target.name === "aiTool" && event.target.checked && event.target.closest("label").innerText.trim() === "其他") {
      const tool = group.closest("[data-schemaform-field]");
      delayed(() => tool.insertAdjacentHTML("beforeend",'<input type="text" placeholder="请输入工具名称">'));
    }
    for (const input of all("input", group)) {
      input.parentElement.classList.toggle("ant-radio-checked", input.checked);
      input.closest("label").classList.toggle("ant-radio-wrapper-checked", input.checked);
    }
  });
  const radioValue = (form, key) => one('[data-schemaform-field=' + key + '] input:checked', form)
    ?.closest("label").textContent.trim();
  const modal = markup => {
    const popup = el("div", "ant-modal", '<div class="ant-modal-content"><div class="ant-modal-body">' + markup + '</div></div>');
    popup.setAttribute("role", "dialog");
    document.body.append(popup);
    return popup;
  };
  function selectAlbum(name) {
    audit.selectedAlbum = name;
    one(".albuminfobar-input").value = name;
    one(".albuminfobar-input").placeholder = name;
  }
  function chooseAlbum() {
    const popup = inlineControls
      ? el("div","albuminfobar-selector-result-wrapper",'<div class="ant-spin-spinning">加载中</div>')
      : modal('<h3>选择专辑</h3><div class="ant-spin-spinning">加载中</div>');
    if (inlineControls) {
      one(".albuminfobar-input").disabled = true;
      one(".albuminfobar-input").placeholder = "搜索专辑";
      one(".albuminfobar-selector").append(popup);
    }
    delayed(() => {
      one(".ant-spin-spinning", popup).remove();
      const choices = el("ul", "ant-select-dropdown-menu", "");
      for (const album of albums) {
        const item = el("li", "ant-select-dropdown-menu-item", album);
        item.setAttribute("role", "option");
        item.onclick = () => { popup.remove(); delayed(() => selectAlbum(album)); };
        choices.append(item);
      }
      if (!albums.length) choices.textContent = "暂无专辑";
      const add = inlineAlbum ? el("div", "albumselector-option-item", "<p>创建新专辑</p>") : el("button", "ant-btn", "添加专辑");
      add.onclick = () => {
        popup.remove();
        if (dismissFirstAdd && !audit.dismissed) {
          audit.dismissed = true;
          if (typeof dismissFirstAdd === "string") albums.push(dismissFirstAdd);
          const picker = one(".albuminfobar-input");
          picker.disabled = false;
          picker.placeholder = "选择专辑";
          return;
        }
        delayed(newAlbum);
      };
      (inlineControls ? popup : one(".ant-modal-body", popup)).append(choices, add);
    });
  }
  function newAlbum() {
    const popup = modal('<h3>添加专辑</h3>' +
      row("coverInfo", "专辑封面", '<div class="mcc-fileselector-ctn">上传封面<input type="file" accept="image/*"></div>') +
      row("name", "专辑名称", '<input type="text" class="ant-input" placeholder="请输入专辑名称">') +
      radio("albumType", "专辑类型", ["专辑", "EP", "Single", "精选集", "合集", "DEMO"]) +
      radio("version", "专辑版本", ["录音室版", "混音版", "伴奏版", "现场版", "Demo版"]) +
      '<button class="ant-btn ant-btn-primary" disabled>保存</button>');
    if (inlineAlbum) {
      const picker = one(".albuminfobar-input");
      const form = el("form", "", "");
      form.setAttribute("data-msform-id","albumform");
      form.append(...all(".ant-row", popup));
      form.append(el("div","ant-row",'<textarea placeholder="输入专辑描述，内容控制在10-2000字之间"></textarea>'));
      popup.remove();
      picker.disabled = true;
      picker.placeholder = "填写专辑信息";
      picker.closest('[class*="albumselector--"]').append(form);
      const input = one('input[placeholder*="专辑名"]', form);
      input.placeholder = "输入专辑名称，50字以内";
      input.oninput = () => { picker.placeholder = input.value; };
      const file = one("input[type=file]",form);
      file.onchange = () => {
        audit.covers.push(file.files[0].name);
        const crop = modal('<h3>编辑封面</h3><button disabled><span style="pointer-events:none">保 存</span></button>');
        delayed(() => { one("button", crop).disabled = false; });
        one('button',crop).onclick = () => {
          audit.cropSaves = (audit.cropSaves ?? 0) + 1;
          crop.remove();
          delayed(() => {
            const image = new Image(22,22);
            image.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22'%3E%3Crect width='22' height='22' fill='gray'/%3E%3C/svg%3E";
            file.parentElement.append(image);
          });
        };
      };
      return;
    }
    const file = one('input[type=file]', popup);
    const save = one("button", popup);
    file.onchange = () => {
      audit.covers.push(file.files[0].name);
      file.value = "";
      const attempt = audit.covers.length;
      const area = file.parentElement;
      for (const child of all("span, img", area)) child.remove();
      const result = el("span", "ant-spin-spinning", "上传中");
      area.append(result);
      delayed(() => {
        if (attempt <= coverFailures) {
          result.className = "ant-form-explain";
          result.textContent = "上传失败";
        } else {
          result.className = "ant-upload-list-item-done";
          result.textContent = "上传成功";
          const cover = new Image(22, 22);
          cover.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22'%3E%3Crect width='22' height='22' fill='gray'/%3E%3C/svg%3E";
          area.append(cover);
          save.disabled = false;
        }
      });
    };
    save.onclick = () => {
      const album = one('input[placeholder*="专辑名"]', popup).value;
      audit.albums.push({ album, albumType: radioValue(popup, "albumType"), albumVersion: radioValue(popup, "version") });
      popup.remove();
      delayed(() => selectAlbum(album));
    };
  }
  const options = {
    language: ["纯音乐", "国语", "英语", "日语", "韩语", "法语", "粤语", "闽南语", "维吾尔语", "藏语", "其他"],
    genre: ["流行 Pop", "流行电子", "电子 Electronic", "R&B Rhythm and blues", "古典 Classical"],
    tagInfoEmotion: ["狂欢", "热血励志", "自信", "思念", "平静", "快乐"],
    tagInfoScene: ["工作", "学习", "驾车", "运动", "清晨", "KTV"],
  };
  const select = (key, title) => row(key, title,
    '<div class="languageStyle--uefu2"><div class="ant-select ant-select-enabled"><div role="combobox" class="ant-select-selection ant-select-selection--multiple">' +
    '<div class="ant-select-selection__rendered"><div class="ant-select-selection__placeholder">选择标签</div><ul>' +
    (key === "language" ? '<li class="ant-select-selection__choice" title="国语"><div class="ant-select-selection__choice__content">国语</div>' +
      '<span class="ant-select-selection__choice__remove">×</span></li>' : '') +
    '<li class="ant-select-search ant-select-search--inline"><input class="ant-select-search__field" type="text"></li>' +
    '</ul></div></div></div></div>');
  const close = () => {
    one(".ant-select-dropdown")?.remove();
    for (const open of all(".ant-select-selection[aria-expanded=true]")) open.setAttribute("aria-expanded","false");
  };
  document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
  document.addEventListener("click", event => {
    if (event.target.closest(".ant-select-dropdown")) return;
    close();
    const trigger = event.target.closest(".ant-select-selection");
    if (!trigger) return;
    trigger.setAttribute("aria-expanded","true");
    trigger.setAttribute("tabindex","0");
    const field = trigger.closest(".ant-row").dataset.schemaformField;
    const language = field === "language";
    const picker = el("div", "ant-select-dropdown ant-select-dropdown--multiple",
      language ? '<ul class="ant-select-dropdown-menu"></ul>' : '<div class="panel--2D7lO"><div class="body"></div></div>');
    const list = one("ul, .body", picker);
    for (const choice of options[field]) {
      const [name, ...suffix] = choice.split(" ");
      const option = language ? el("li", "ant-select-dropdown-menu-item", name)
        : el("div", "panel-item able", '<p class="able">' + name + '</p>' + (suffix.length ? '<p class="able">' + suffix.join(" ") + '</p>' : ""));
      if (language) option.setAttribute("role","option");
      option.onclick = () => {
        const ul = one("ul", trigger);
        if (!picker.isConnected) return;
        const chosen = el("li", "ant-select-selection__choice", '<div class="ant-select-selection__choice__content">' + choice + '</div>');
        chosen.title = choice;
        const remove = el("span", "ant-select-selection__choice__remove", "×");
        remove.onclick = event => { event.stopPropagation(); chosen.remove(); close(); };
        chosen.append(remove);
        if (inlineAlbum && field === "tagInfoEmotion" && !audit.droppedMood) {
          audit.droppedMood = true;
          close();
          return;
        }
        ul.prepend(chosen);
        option.className = language ? "ant-select-dropdown-menu-item ant-select-dropdown-menu-item-selected" : "panel-item selected";
        if (language) close();
      };
      list.append(option);
    }
    document.body.append(picker);
  });
  function song(title, index) {
    const block = el("div", "container--3657T",
      '<div class="btnCtnContainer--Bx9le active--DusEc"><div class="barCtn--3YzVj"><div class="barLeft--3O6Nr">' +
      '<div class="barNo--20IrN">' + index + '</div><div class="barPlayModule--2LsVI"><div class="barPlayControl--1mQ7y">' +
      '<p class="barMusicInfo--k7OHh"><span class="barMusicName--CTGMh">' + title + '</span>' +
      '<span class="barMusicTime--3wUtq">0:00/3:21</span></p></div></div></div>' +
      '<div class="barOps--FtqEu">替换<input type="file" accept="audio/mp3,audio/wav"> 删除 详情</div></div></div>' +
      '<div class="formSection--2z42w"><form data-msform-id="uploadProcessSongForm">' +
      radio("songTag", "歌曲类型", ["原创", "翻唱", "remix"]) +
      radio("songVersion", "歌曲版本", ["录音室", "混音", "伴奏", "现场", "Demo"]) +
      row("name", "歌曲名", '<input placeholder="输入歌曲名，提交后，每30天只能修改一次" value="' + title + '">') +
      select("language", "语种") + select("genre", "曲风标签") +
      select("tagInfoEmotion", "情绪标签(选填)") + select("tagInfoScene", "场景标签(选填)") +
      radio("aiTag", "是否AI作品", ["是", "否"], "否") +
      row("lyricObj", "歌词", '<div class="lyricEditorWrapper--2t1iQ"><div class="lyricEdits--KsLRG"><div class="quill">' +
        '<div class="ql-container ql-snow"><div class="ql-editor" contenteditable="true"><p><br></p></div></div></div></div>' +
        '<span class="editLyricBtn--3WyoA">制作滚动歌词</span></div>') +
      row("artistCommentWithAudio", "主创说（推荐填写）", '<textarea placeholder="发布主创说，歌曲可获平台推歌扶持，提升歌曲综合收益"></textarea>') +
      row("relateAccompany", "歌曲伴奏(选填)", '<input type="file" accept="audio/mp3,audio/wav">') +
      row("applyActivityId", "活动(选填)", '<p>参与活动投稿期间，该投稿作品无法编辑修改哦！</p><div class="tagList--2Mnp_"></div>') +
      '<input type="file" accept=".rar,.zip"></form></div>');
    const tags = one(".tagList--2Mnp_", block);
    for (let i = 0; i < activityCount; i++) {
      const tag = el("span", "ant-tag ant-tag-checkable tagItem--DRUCx", "本地活动" + (i + 1));
      tag.onclick = () => tag.classList.toggle("ant-tag-checkable-checked");
      const wrap = el("div", "tagItemWrapper--32Liv", "");
      wrap.append(tag);
      tags.append(wrap);
    }
    const edit = one(".editLyricBtn--3WyoA", block);
    one(".ant-select-selection__choice__remove", block).onclick = event => {
      event.stopPropagation();
      event.target.closest("li").remove();
      close();
    };
    if (inlineControls) {
      const smart = el("div","btn--mock","智能识别滚动歌词");
      smart.onclick = () => edit.click();
      edit.parentElement.append(smart);
    }
    edit.onclick = () => {
      const editor = one(".ql-editor", block);
      const lyrics = editor.innerText.trim();
      const popup = modal('<h3>制作滚动歌词</h3><button>智能识别滚动歌词</button><p>准备识别</p><button disabled>保存</button>');
      const [recognize, save] = all("button", popup);
      if (inlineControls) save.innerHTML = "<span>保 存</span>";
      recognize.onclick = () => {
        audit.recognized.push({ title, lyrics });
        recognize.disabled = true;
        one("p", popup).textContent = "正在制作…";
        delayed(() => { one("p", popup).textContent = "制作完成"; save.disabled = false; });
      };
      save.onclick = () => {
        popup.remove();
        delayed(() => {
          edit.firstChild.textContent = "编辑滚动歌词";
          editor.textContent = "[00:00.100]" + lyrics;
          audit.saved.push(title);
        });
      };
    };
    if (creditMode) {
      audit.credits ??= {};
      const log = audit.credits[title] = [];
      for (const [key, label] of [["artist","歌手名"],["lyricist","作词"],["composer","作曲"],["arranger","编曲"]]) {
        const item = el("div","ant-row",'<div>' + label + '</div><label class="ant-checkbox-wrapper">' +
          '<input type="checkbox" checked>我是' + label + '</label><div class="ant-select"><input disabled></div>');
        const input = one(".ant-select input",item);
        const self = one("input[type=checkbox]",item);
        if (creditMode==="manual") { self.checked=false; input.disabled=false; }
        self.onchange = () => { log.push([key,self.checked]); input.disabled=self.checked; };
        input.oninput = () => {
          const name=input.value;
          log.push([key,"search",name]);
          const list=el("div","ant-select-dropdown","");
          for(const option of [name+"同名",name,...(creditMode==="duplicate" ? [name] : [])]){
            const choice=el("li","ant-select-dropdown-menu-item","<span></span><small>音乐人</small>");
            one("span",choice).textContent=option;
            choice.onclick=()=>{
              log.push([key,"select",option]);
              const token=el("span","ant-select-selection__choice__content","");
              token.textContent=creditMode==="mismatch" ? "错误同名" : option;
              input.before(token);
              input.value="";
              list.remove();
            };
            list.append(choice);
          }
          delayed(()=>document.body.append(list));
        };
        one("form",block).append(item);
      }
    }
    return block;
  }
  function promotion(title, placeholder) {
    const box = el("div", "box--TsttW", '<div class="boxLabel--3gTNc">' + title + '</div><div class="boxCtx--ugN0H">' +
      '<div class="boxInput--1iB5a"><textarea class="ant-input" placeholder="' + placeholder + '"></textarea>' +
      '<div class="aiActionWrap--1yWBZ"><img class="aiAction--2HZz8" alt="AI润色" width="35" height="25"></div></div></div>');
    one("img", box).onclick = () => {
      if (title !== "发布站内笔记") { audit.forbidden.push(title); return; }
      const area = one("textarea", box);
      audit.polish.push(area.value);
      const error = el("p", "ant-message-error", "润色失败");
      delayed(() => {
        if (audit.polish.length <= polishFailures) {
          box.append(error);
          setTimeout(() => error.remove(), 500);
        } else {
          area.value = "润色完成：" + area.value;
          area.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
    };
    return box;
  }
  function authorization() {
    const auth = el("div", "content--1OxTt", '<form><div class="itemWrapper--1hj3"><h4 class="itemTitle--12A3i">版权授权类型</h4>' +
      '<div class="container--2-wwt"></div></div></form><div class="itemWrapper--1hj3"><h4 class="itemTitle--12A3i">授权协议</h4></div>' +
      '<section class="mc-protocol-checkbox-group"><p>向下滚动并完整阅读协议后可勾选</p>' +
      '<div class="ant-checkbox-group"><label><input type="checkbox" class="ant-checkbox-input">我已阅读并同意《测试协议一》</label></div></section>' +
      '<section class="mc-protocol-checkbox-group"><p>向下滚动并完整阅读协议后可勾选</p>' +
      '<div class="ant-checkbox-group"><label><input type="checkbox" class="ant-checkbox-input">我已阅读并同意《测试协议二》</label></div>' +
      '<div class="signActionArea--2D4_u"><div class="bottomArea--2wfu"><div class="inputCtn--1X1g">' +
      '<div class="mcc-captcha-input-wrapper"><input class="ant-input mcc-captcha-input-input" placeholder="请输入验证码">' +
      '<button class="ant-btn mcc-captcha-input-button"><span>获取验证码</span></button></div></div>' +
      '<button class="ant-btn ant-btn-primary ant-btn-round"><span>签约授权</span></button></div></div></section>');
    for (const label of ["独家授权3年", "非独家歌曲授权", "独家音乐人"]) {
      const card = el("div", "cardWrapper--1AB5f" + (label === "独家音乐人" ? " checked--1BYY3" : ""),
        '<div class="titleSection--2pDnP"><h6 class="title--2n2V7">' + label + '</h6></div>');
      card.onclick = () => {
        all(".cardWrapper--1AB5f", auth).forEach(el => el.classList.toggle("checked--1BYY3", el === card));
      };
      one(".container--2-wwt", auth).append(card);
    }
    for (const control of all("button, input[type=checkbox]", auth))
      control.onclick = () => audit.forbidden.push(control.textContent || "协议");
    mount(auth);
  }
  function income() {
    const income = el("div", "content--1OxTt", '<h4>您上传的歌曲可获得收益</h4><div>加入会员包</div>' +
      '<table class="ant-table"><thead><tr><th>歌曲名</th></tr></thead><tbody class="ant-table-tbody"></tbody></table>' +
      '<div class="footer--11F-b"><button class="ant-btn ant-btn-primary"><span>下一步</span></button></div>');
    const files = audit.uploadSets.flat();
    const chunk = earningsSize || files.length;
    const pager = el("ul", "ant-pagination", '<li class="ant-pagination-next"><button>后页</button></li>');
    const nextPage = one("li", pager);
    function show(start) {
      one("tbody", income).replaceChildren();
      for (const file of files.slice(start, start + chunk)) {
        const row = el("tr", "ant-table-row ant-table-row-level-0", "<td></td><td></td>");
        one("td", row).textContent = wrongReceipt ? "非本批作品" : file.slice(0,-4);
        one("tbody", income).append(row);
      }
      nextPage.classList.toggle("ant-pagination-disabled", start + chunk >= files.length);
      nextPage.onclick = () => delayed(() => show(start + chunk));
    }
    show(0);
    one("button", income).onclick = () => { audit.next.push("收益设置"); authorization(); };
    if (chunk < files.length) income.append(pager);
    if (inlineControls) {
      income.innerHTML = '<h3>您上传的歌曲可获得收益</h3><div><div>加入音乐人赞赏计划</div><div>你已加入音乐人赞赏计划，发布的歌曲默认开启赞赏入口。</div></div>' +
        '<button>上一步</button><button>下一步</button>';
      one("button:last-child", income).onclick = () => { audit.next.push("收益设置"); authorization(); };
    }
    mount(income);
  }
  const page = el("div", "content--1OxTt", '<h4>专辑</h4><div class="albumselector--1HbXK"><div class="normalalbum-albuminfobar--2NnAp">' +
    '<div class="albuminfobar-selector albuminfobar-selector-exhibit"><input class="ant-input ant-input-disabled albuminfobar-input" disabled>' +
    '<div class="albuminfobar-button-grp"><button class="ant-btn ant-btn-link"><span>重新选择</span></button></div></div></div></div>' +
    '<div><div class="titleSection--2CURb"><h4>歌曲</h4>保存至草稿箱</div><div class="ant-spin-nested-loading">' +
    '<div class="ant-spin-container"><div class="songList--1ZCLH"></div></div></div>' +
    '<div class="uploadTriggerArea--2o1q7"><div class="mcc-fileselector-ctn uploaderWrapper--3baHT">' +
    '<input type="file" accept="audio/mp3,audio/wav" multiple><div class="ctn--1Hxh1 mc-draggable">' +
    '<div>点击或将歌曲文件拖到此处上传</div>须为MP3/WAV格式</div></div></div></div>' +
    '<div class="promotionSetting--QXIYF"><div class="label--37Uih">宣传新歌</div><div class="content--2TbdO"></div></div>' +
    '<input type="file" accept="image/*"><div class="footer--11F-b"><button class="ant-btn ant-btn-primary"><span>下一步</span></button></div>');
  one(".albuminfobar-input", page).value = "先前选中的专辑";
  one(".albuminfobar-button-grp button", page).onclick = chooseAlbum;
  if (inlineControls) {
    one(".albuminfobar-button-grp", page).remove();
    const picker = one(".albuminfobar-input", page);
    picker.disabled = false;
    picker.value = "";
    picker.placeholder = "选择专辑";
    picker.onclick = chooseAlbum;
    picker.parentElement.append(el("div","extra-controls",'<input type="file" accept="image/*"><input placeholder="输入专辑名称">'));
  }
  one(".content--2TbdO", page).append(promotion("私信通知粉丝", "与粉丝分享你的新歌动态、创作灵感、歌曲背后的故事等等"),
    promotion("发布站内笔记", "#话题#用笔记宣传你的新作，分享创作背后的灵感故事、音乐趣事等，设置周边福利更容易吸引歌迷互动哦～"));
  document.addEventListener("change", event => {
    const field = event.target;
    if (field.type !== "file") return;
    if (field.closest(".ant-modal") && field.accept === "image/*") return;
    if (inlineAlbum && field.closest('form[data-msform-id="albumform"]')) return;
    if (!field.closest(".uploadTriggerArea--2o1q7")) { audit.forbidden.push("错误上传入口"); return; }
    const names = Array.from(field.files, f => f.name);
    audit.uploadSets.push(names);
    delayed(() => names.toReversed().forEach((name, i) => one(".songList--1ZCLH", page).append(song(name.slice(0,-4), i + 1))));
  });
  one(".footer--11F-b button", page).onclick = () => {
    audit.next.push("上传作品");
    if (inlineAlbum) {
      audit.description = one('textarea[placeholder*="专辑描述"]',page).value;
      if (audit.description.length < 10 || audit.description.length > 2000) {
        audit.forbidden.push("介绍不能为空");
        return;
      }
    }
    audit.fields = all('form:not([data-msform-id="albumform"])', page).map(form => {
      const tags = key => all('[data-schemaform-field=' + key + '] .ant-select-selection__choice__content', form).map(el => el.textContent);
      return { title: one('[data-schemaform-field=name] input', form).value,
        songType: radioValue(form, "songTag"), songVersion: radioValue(form, "songVersion"), ai: radioValue(form, "aiTag"),
        aiTool: one('select[name=aiTool]',form)?.value ?? (one('[name=aiTool]:checked',form) ? radioValue(form,"aiTool") : undefined),
        otherAiTool: one('input[placeholder="请输入工具名称"],input[placeholder="请输入其他AI工具名称"]',form)?.value,
        language: tags("language"), genres: tags("genre"), moods: tags("tagInfoEmotion"), scenes: tags("tagInfoScene"),
        activities: all(".ant-tag-checkable-checked", form).map(el => el.textContent),
        rolling: one(".ql-editor", form).innerText };
    });
    audit.note = one("textarea[placeholder*=用笔记]", page).value;
    audit.fanMessage = one("textarea[placeholder*=与粉丝]", page).value;
    income();
  };
  mount(page);
}
