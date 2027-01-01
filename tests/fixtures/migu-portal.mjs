// Only synthetic titles and controls are used. Every browser request is intercepted in the tests.
export function miguPortalFixture(options) {
  return '<!doctype html><meta charset="utf-8"><script>(' + install.toString() + ')(' + JSON.stringify(options) + ')</script>';
}

function install(options) {
  document.addEventListener("DOMContentLoaded", () => {
    document.body.innerHTML = '<header class="video-header"><span class="header_user"><div class="login_container" hidden><div class="info_img_group">退出登录</div></div></span>' +
      '<div class="video-right-login-list"><div class="video-login-head"><span role="button">模拟账号</span></div></div></header>' +
      '<nav class="video-menu"><div class="menu-head"><div class="head-number1">视频号 : 9999990002</div><div class="head-number2">达人ID : 9999990001</div></div>' +
      '<div class="head-btn" role="button"><span>发布作品</span></div><div class="el-submenu__title">作品管理</div>' +
      '<ul><li class="el-menu-item">我上传的</li></ul></nav>' +
      '<ul class="el-dropdown-menu" id="publish-menu" hidden><li class="el-dropdown-menu__item"> 发布音频 </li></ul>' +
      '<section class="publish-home publish-audio-home" hidden><div class="batch-upload-card batch-audio-upload"><input class="file-input" type="file" accept=".mp3,.wav,.ape,.flac" multiple hidden><div class="batch-upload-trigger">批量上传</div></div></section>' +
      '<div class="el-dialog batch-audio-upload-dialog" role="dialog" hidden><div class="dialog-title"><span class="tip">上传完成后，请前往 我上传的</span></div>' +
      '<table class="el-table__body"><tbody></tbody></table><button class="collapse-button">关闭</button></div>' +
      '<div class="main-wrapper" hidden><h2>我上传的</h2><div class="content-tabs"><button> 视频（0） </button><button data-audio-tab class="active"></button></div>' +
      '<section class="audio-batch-manage"><input class="hidden-input" type="file" multiple hidden>' +
      '<div class="toolbar-actions"><button class="audio-upload-button">批量上传歌词/封面</button><button class="audio-delete-button">批量删除</button></div>' +
      '<div class="audio-list"></div><div class="footer-selection"><label class="el-checkbox"><input type="checkbox">全选</label><span class="selected-count"></span>' +
      '<div class="audio-publish-btn">去发布</div><div class="selection-cancel">取消</div></div>' +
      '<div class="el-pagination"><span class="el-pagination__total"></span><button class="btn-prev">上一页</button><ul class="el-pager"><li class="number active"></li></ul><button class="btn-next">下一页</button></div></section></div>' +
      '<ul class="el-dropdown-menu" id="materials-menu" hidden><li class="el-dropdown-menu__item">批量上传歌词</li><li class="el-dropdown-menu__item">批量上传封面</li></ul>' +
      '<div class="el-dialog material-upload-dialog" role="dialog" hidden><div class="material-dialog-title"></div></div>' +
      '<div class="el-dialog material-progress-dialog" role="dialog" aria-label="批量歌词/封面上传" hidden><button aria-label="Close">关闭</button>' +
      '<div class="material-progress-summary">上传完成</div><table class="el-table__body"><tbody></tbody></table></div>' +
      '<div class="el-dialog" role="dialog" aria-label="一键发布模版" hidden><div class="audio-template-content"></div><button class="confirm-template">确定</button></div>' +
      '<div class="el-dialog" role="dialog" aria-label="新增发布模版" hidden><div class="el-form"></div><button class="save-template">保存</button></div>' +
      '<div class="el-dialog" role="dialog" aria-label="发布结果" hidden><table><thead><tr><th>音频名称</th><th>发布结果</th></tr></thead><tbody></tbody></table><button aria-label="Close">关闭</button></div>' +
      '<div class="el-message-box__wrapper" role="dialog" aria-label="提示" hidden><div class="el-message-box__message"></div><button class="confirm-delete">确定</button></div>' +
      '<div role="dialog" aria-label="统一发布协议" hidden><button>同意并发布</button></div>';

    const q = (selector) => document.querySelector(selector);
    if (options.creatorIdDelayAfterReload) {
      if (sessionStorage.getItem("migu-fixture-opened")) {
        const creatorId = q(".head-number2");
        const header = q(".video-header");
        creatorId.hidden = true;
        header.setAttribute("aria-busy", "true");
        setTimeout(() => { creatorId.hidden = false; }, options.creatorIdDelayAfterReload);
        setTimeout(() => { header.removeAttribute("aria-busy"); }, options.creatorIdDelayAfterReload + 500);
      }
      sessionStorage.setItem("migu-fixture-opened", "yes");
    }
    if (options.collapsedWorksMenu) {
      const uploads = q(".video-menu li.el-menu-item").parentElement;
      uploads.hidden = true;
      q(".video-menu .el-submenu__title").onclick = () => { uploads.hidden = !uploads.hidden; };
    }
    const log = window.miguFixtureLog = { uploads: [], submitted: [], deleted: [], allClicks: 0, template: null, acceptedAgreement: false };
    const showMessage = (text, cssClass = "") => {
      const message = document.createElement("div");
      message.className = "el-message " + cssClass;
      const content = document.createElement("p");
      content.className = "el-message__content";
      content.textContent = text;
      message.append(content);
      document.body.append(message);
    };
    if (options.staleReceipt) showMessage("发布成功，共2条", "el-message--success");
    const titleOf = (fileName) => fileName.slice(0, fileName.lastIndexOf("."));
    const audioDialog = q(".batch-audio-upload-dialog");
    const audioClose = audioDialog.querySelector("button");
    if (options.newAudioDialog) {
      audioDialog.classList.remove("batch-audio-upload-dialog");
      audioDialog.querySelector(".tip").classList.remove("tip");
      const summary = document.createElement("div");
      summary.className = "upload-summary";
      summary.textContent = "总计2个";
      audioDialog.prepend(summary);
      audioClose.classList.remove("collapse-button");
      audioClose.setAttribute("aria-label", "Close");
      q(".batch-upload-card").append(audioDialog);
    }
    const setupDialog = q('[aria-label="一键发布模版"]');
    const outcomeDialog = q('[aria-label="发布结果"]');
    const confirmDialog = q(".el-message-box__wrapper");
    const main = q(".main-wrapper");
    const audioTab = q("[data-audio-tab]");
    const audioDrafts = q(".audio-batch-manage");
    window.miguAudioTabClicks = 0;
    audioTab.onclick = () => {
      window.miguAudioTabClicks++;
      audioTab.classList.add("active");
      audioDrafts.hidden = false;
    };
    let pageNumber = 1;
    const pageSize = options.pageSize ?? 10;
    const rows = (options.oldTitles ?? ["已有草稿"]).map(title => ({ title, selected: true, status: "发布失败" }));
    const rowsOnPage = () => rows.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
    const syncSelection = () => {
      const selected = rows.filter(row => row.selected).length;
      q(".selected-count").textContent = "共选择了" + selected + "条";
      q(".audio-publish-btn").hidden = selected === 0;
      const checkbox = q(".footer-selection input");
      checkbox.checked = selected > 0 && selected === rows.length;
      checkbox.closest("label").classList.toggle("is-checked", checkbox.checked);
    };
    const render = () => {
      audioTab.textContent = " 音频（" + rows.length + "） ";
      q(".el-pagination__total").textContent = "共 " + rows.length + " 条";
      q(".el-pager .active").textContent = String(pageNumber);
      q(".btn-prev").disabled = pageNumber === 1;
      q(".btn-next").disabled = pageNumber * pageSize >= rows.length;
      const visible = rowsOnPage();
      const list = q(".audio-list");
      for (const child of [...list.children]) if (!visible.some(row => row.element === child)) child.remove();
      for (const row of visible) {
        if (!row.element) {
          const element = document.createElement("div");
          element.className = "audio-row";
          element.innerHTML = '<label class="el-checkbox row-checkbox"><span class="el-checkbox__input"><span class="el-checkbox__inner"></span>' +
            '<input class="el-checkbox__original" type="checkbox"></span></label><div class="cover-wrap"></div><div class="audio-meta">' +
            '<div class="audio-name"><span></span></div><div class="duration">00:03</div></div><div class="publication-status"></div>' +
            '<div class="row-actions"><button class="delete-icon" title="删除">×</button></div>';
          row.element = element;
          const label = element.querySelector("label");
          const checkbox = element.querySelector("input");
          checkbox.onchange = () => {
            row.selected = checkbox.checked;
            label.classList.toggle("is-checked", checkbox.checked);
            syncSelection();
          };
          const name = element.querySelector(".audio-name span");
          name.title = row.title;
          name.textContent = row.title;
          element.querySelector(".delete-icon").onclick = () => {
            confirmDialog.hidden = false;
            q(".el-message-box__message").textContent = options.officialOutcome ? "确定删除选中的1条音频吗？" : "确定删除音频「" + row.title + "」？";
            q(".confirm-delete").onclick = () => {
              log.deleted.push(row.title);
              rows.splice(rows.indexOf(row), 1);
              confirmDialog.hidden = true;
              render();
            };
          };
        }
        row.element.querySelector("input").checked = row.selected;
        row.element.querySelector("label").classList.toggle("is-checked", row.selected);
        row.element.querySelector(".publication-status").textContent = row.status ?? "";
        list.append(row.element);
      }
      syncSelection();
    };
    const fillTable = (table, matrix) => {
      table.replaceChildren(...matrix.map(values => {
        const row = document.createElement("tr");
        for (const value of values) row.insertCell().textContent = value;
        return row;
      }));
    };

    const publishMenu = q("#publish-menu");
    const publishTrigger = q(".head-btn");
    const entryClicks = window.miguPublishEntryClicks = [];
    let videoPage;
    const openAudio = via => {
      entryClicks.push(via);
      publishMenu.hidden = true;
      if (videoPage) videoPage.hidden = true;
      q(".publish-audio-home").hidden = false;
      main.hidden = true;
    };
    if (options.videoPublishingPage || options.duplicatePublishMenu) publishTrigger.setAttribute("aria-controls", publishMenu.id);
    if (options.videoPublishingPage) {
      videoPage = document.createElement("section");
      videoPage.className = "publish-home publish-video-home";
      videoPage.innerHTML = '<div class="publish-switch"><button type="button" class="switch-tab active" aria-current="page">发布视频</button>' +
        '<button type="button" class="switch-tab"> 发布音频 </button></div>' +
        '<div class="batch-upload-card"><div class="batch-upload-trigger">批量上传</div><input type="file" accept=".mp4,.mov,.m4v" multiple hidden></div>';
      videoPage.querySelector("button:last-child").onclick = () => openAudio("page-tab");
      videoPage.querySelector("input").onchange = () => log.uploads.push(["video", []]);
      document.body.append(videoPage);
      publishMenu.hidden = false;
    }
    if (options.duplicatePublishMenu) {
      const otherMenu = document.createElement("ul");
      otherMenu.className = "el-dropdown-menu";
      otherMenu.innerHTML = '<li class="el-dropdown-menu__item">发布音频</li>';
      otherMenu.onclick = () => entryClicks.push("unrelated-menu");
      document.body.append(otherMenu);
    }
    publishTrigger.onclick = () => { publishMenu.hidden = options.videoPublishingPage && !publishMenu.hidden; };
    publishMenu.querySelector("li").onclick = () => openAudio("publish-menu");
    q(".el-menu-item").onclick = () => {
      if (!loading.hidden) window.miguDialogOperationsWhileLoading++;
      q(".publish-audio-home").hidden = true;
      main.hidden = false;
      pageNumber = 1;
      render();
      if (options.videoOnly || options.audioTabDelay) {
        audioTab.hidden = true;
        audioTab.classList.remove("active");
        audioDrafts.hidden = true;
      }
      if (options.audioTabDelay) setTimeout(() => { audioTab.hidden = false; }, options.audioTabDelay);
    };
    audioClose.onclick = () => closeDialog(audioDialog);
    q(".btn-prev").onclick = () => { pageNumber--; render(); };
    q(".btn-next").onclick = () => { pageNumber++; render(); };
    q(".selection-cancel").onclick = () => { for (const row of rows) row.selected = false; render(); };
    q(".footer-selection input").onchange = (event) => {
      log.allClicks++;
      for (const row of rows) row.selected = event.target.checked;
      render();
    };
    q(".audio-delete-button").onclick = () => { throw Error("Could delete an unrelated draft"); };

    q(".batch-upload-card input").onchange = (event) => {
      const names = [...event.target.files].map(file => file.name);
      log.uploads.push(["audio", names]);
      audioDialog.hidden = false;
      if (options.audioRetryFailures) {
        const attempts = window.miguAudioRetries = [];
        let showLateFailure;
        const pending = new Set(names);
        const body = audioDialog.querySelector("tbody");
        fillTable(body, names.map(name => [name, "正在保存，等待接口结果...", ""]));
        [...body.rows].forEach((row, index) => {
          const name = names[index];
          let remaining = options.audioRetryFailures[index];
          const renderRetry = () => {
            row.cells[1].textContent = "请求异常";
            const retry = document.createElement("span");
            retry.textContent = "重新上传";
            row.cells[2].replaceChildren(retry);
            if (options.audioRetryControlDelay) {
              retry.style.pointerEvents = "none";
              setTimeout(() => { retry.style.pointerEvents = ""; }, options.audioRetryControlDelay);
            }
            retry.onclick = () => {
              attempts.push(name);
              if (attempts.length === 1) showLateFailure?.();
              row.cells[2].replaceChildren();
              row.cells[1].textContent = "正在保存，等待接口结果...";
              setTimeout(() => {
                if (--remaining > 0) return renderRetry();
                rows.unshift({ title: titleOf(name), selected: false });
                row.cells[1].textContent = "上传成功";
                pending.delete(name);
                if (options.audioDialogAutoCloses && pending.size === 0) {
                  body.replaceChildren();
                  audioDialog.hidden = true;
                }
              }, options.audioRetryResultDelays?.[index] ?? 150);
            };
          };
          // Reveal the second failure only after the first round has started.
          if (index === options.audioRetryLateRow) showLateFailure = renderRetry;
          else renderRetry();
        });
        return;
      }
      fillTable(audioDialog.querySelector("tbody"), names.map(name => [name, "正在上传中...99%"]));
      setTimeout(() => {
        const saved = options.audioDraftMissing ? names.slice(0, -1) : names;
        rows.unshift(...saved.map(name => ({ title: titleOf(name), selected: false })));
        if (options.audioDialogAutoCloses) {
          audioDialog.querySelector("tbody").replaceChildren();
          audioDialog.hidden = true;
        } else {
          fillTable(audioDialog.querySelector("tbody"), names.map(name => [name, "上传成功"]));
        }
      }, options.audioDialogAutoCloses ? 500 : 75);
    };
    const materialsTrigger = q(".toolbar-actions > .audio-upload-button");
    const showMaterials = () => {
      if (!loading.hidden) window.miguDialogOperationsWhileLoading++;
      q("#materials-menu").hidden = false;
    };
    if (options.officialMaterialsMenu) {
      materialsTrigger.classList.add("el-dropdown-selfdefine");
      materialsTrigger.setAttribute("aria-haspopup", "list");
      materialsTrigger.setAttribute("aria-controls", "materials-menu");
      materialsTrigger.innerHTML = '<i class="el-icon-document"></i><span> 批量上传歌词/封面 </span>';
      const dropdown = document.createElement("div");
      dropdown.className = "el-dropdown";
      materialsTrigger.before(dropdown);
      dropdown.append(materialsTrigger);
      dropdown.insertAdjacentHTML("beforebegin", '<div class="batch-audio-upload"><button class="audio-upload-button">批量上传音频</button></div>');
      const style = document.createElement("style");
      style.textContent = '.el-icon-document::before { content: "\\e785"; }';
      document.head.append(style);
      materialsTrigger.addEventListener("mouseenter", () => setTimeout(showMaterials, 250));
      document.body.insertAdjacentHTML("beforeend", '<ul class="el-dropdown-menu"><li class="el-dropdown-menu__item">批量上传歌词</li><li class="el-dropdown-menu__item">批量上传封面</li></ul>');
    } else {
      materialsTrigger.onclick = showMaterials;
    }
    for (const entry of document.querySelectorAll("#materials-menu li")) entry.onclick = () => {
      q("#materials-menu").hidden = true;
      q(".material-dialog-title").textContent = entry.textContent;
      q(".material-upload-dialog").hidden = false;
      q(".hidden-input").accept = entry.textContent.endsWith("歌词") ? ".txt,.lrc" : ".jpg,.jpeg,.png";
    };
    q(".hidden-input").onchange = (event) => {
      const kind = event.target.accept.includes(".lrc") ? "lyrics" : "cover";
      const names = [...event.target.files].map(file => file.name);
      log.uploads.push([kind, names]);
      q(".material-upload-dialog").hidden = true;
      q(".material-progress-dialog").hidden = false;
      fillTable(q(".material-progress-dialog tbody"), names.map(name => [
        name, "100%", rows.filter(row => row.title === titleOf(name)).length === 1 ? "成功" : "失败，未找到对应音频",
      ]));
      event.target.value = "";
    };
    q(".material-progress-dialog button").onclick = () => closeDialog(q(".material-progress-dialog"));

    const addTemplate = (template) => {
      const card = document.createElement("div");
      card.className = "audio-template-card";
      card.innerHTML = '<label class="el-radio"><input name="template" type="radio"><div class="template-card-name"></div></label>';
      card.querySelector(".template-card-name").textContent = template;
      const input = card.querySelector("input");
      input.onchange = () => {
        for (const label of setupDialog.querySelectorAll(".el-radio")) label.classList.toggle("is-checked", label.querySelector("input").checked);
        log.template = template;
      };
      q(".audio-template-content").append(card);
    };
    for (const template of options.newTemplate ? ["模拟模版副本"] : ["模拟模版副本", "模拟模版"]) {
      addTemplate(template);
    }
    const templateForm = q('[aria-label="新增发布模版"]');
    const form = q(".el-form");
    const formField = (name, controls) => {
      const field = document.createElement("div");
      field.className = "el-form-item";
      field.innerHTML = '<label class="el-form-item__label"></label><div class="el-form-item__content">' + controls + '</div>';
      field.querySelector("label").textContent = name;
      form.append(field);
      return field;
    };
    const nameInput = formField("模版名称", '<div class="el-input"><input class="el-input__inner" maxlength="30"></div>').querySelector("input");
    const dropdown = (name, choices, multiple = false) => {
      const tagsMarkup = multiple ? '<div class="el-select__tags" style="position:absolute;inset:0"><input class="el-select__input" style="width:1px"></div>' : '';
      const field = formField(name, '<div class="el-select" style="position:relative;display:inline-block">' + tagsMarkup +
        '<div class="el-input"><input class="el-input__inner" readonly placeholder="请选择"><i class="el-select__caret"></i></div></div>');
      const box = field.querySelector(".el-select");
      const input = field.querySelector(".el-input__inner");
      const tags = field.querySelector(".el-select__tags");
      const select = document.createElement("div");
      select.className = "el-select-dropdown el-popper";
      select.hidden = true;
      const list = document.createElement("ul");
      list.className = "el-select-dropdown__list";
      list.style.cssText = "max-height:82px;overflow:auto";
      select.append(list);
      const toggle = open => {
        select.hidden = !open;
        box.querySelector(".el-select__caret").classList.toggle("is-reverse", open);
      };
      (multiple ? tags : input).onclick = () => toggle(select.hidden);
      document.addEventListener("pointerdown", event => {
        if (!box.contains(event.target) && !select.contains(event.target)) toggle(false);
      });
      const selected = [];
      for (const option of choices) {
        const item = document.createElement("li");
        item.className = "el-select-dropdown__item";
        const label = document.createElement("span");
        label.textContent = option;
        item.append(label);
        item.onclick = () => {
          if (!multiple) {
            input.value = option;
            toggle(false);
            return;
          }
          selected.push(option);
          const tag = document.createElement("span");
          tag.className = "el-select__tags-text";
          tag.textContent = option;
          tags.append(tag);
          if (options.closeGenreMenuAfterPick) toggle(false);
        };
        list.append(item);
      }
      document.body.append(select);
      return () => multiple ? selected : input.value;
    };
    const language = dropdown("语种", ["纯音乐", "中文", "英语", "日语", "韩语"]);
    const genres = dropdown("曲风流派", ["国风", "流行", "节奏布鲁斯", "布鲁斯", "嘻哈", "爵士", "乡村", "民谣", "古典", "世界音乐"], true);
    const scope = options.fixedCopyrightScope ? null : formField("版权授权范围", '<label class="el-radio"><input type="radio" name="scope" value="全球" checked>全球</label>' +
      '<label class="el-radio"><input type="radio" name="scope" value="中国大陆">中国大陆</label>');
    const proof = formField("版权证明材料", '<label class="el-radio is-disabled"><input type="radio" checked disabled>统一发布协议</label>' +
      (options.proofPicker ? '<input type="file">' : ''));
    const proofPicker = proof.querySelector('input[type=file]');
    if (proofPicker) proofPicker.onchange = () => log.uploads.push(["proof", [...proofPicker.files].map(file => file.name)]);
    const creator = dropdown("创作者声明", ["个人原创", "AI工具原创生成", "二次演绎、改编", "AI工具二次演绎、改编生成"]);
    const add = document.createElement("div");
    add.className = "audio-template-add";
    add.textContent = "一键发布模板";
    add.onclick = () => { templateForm.hidden = false; };
    q(".audio-template-content").append(add);
    q(".save-template").onclick = () => {
      log.created = {
        name: nameInput.value,
        language: language(),
        genres: genres(),
        copyrightScope: scope?.querySelector("input:checked").value ?? "全球",
        creatorDeclaration: creator(),
      };
      addTemplate(nameInput.value);
      templateForm.hidden = true;
    };
    const loading = document.createElement("div");
    loading.className = "el-loading-mask";
    loading.hidden = true;
    loading.textContent = "加载中";
    document.body.append(loading);
    const closeDialog = dialog => {
      dialog.hidden = true;
      if (options.slowPublishDialogs) {
        loading.hidden = false;
        setTimeout(() => { loading.hidden = true; }, 350);
      }
    };
    window.miguConfirmClicks = 0;
    window.miguDialogOperationsWhileLoading = 0;
    q(".audio-publish-btn").onclick = () => {
      setupDialog.hidden = false;
      if (options.slowPublishDialogs) q(".confirm-template").disabled = true;
    };
    if (options.slowPublishDialogs) setupDialog.addEventListener("change", () => {
      loading.hidden = false;
      setTimeout(() => {
        loading.hidden = true;
        q(".confirm-template").disabled = false;
      }, 600);
    });
    q(".confirm-template").onclick = () => {
      window.miguConfirmClicks++;
      const selected = rows.filter(row => row.selected);
      if (options.quotaRejected) {
        loading.hidden = false;
        showMessage("音频发布失败\n失败原因：\n该账号剩余发布次数为1，超过上限", "el-message--warning audio-publish-result-message");
        setTimeout(() => { loading.hidden = true; }, 500);
        return;
      }
      if (options.missingLyricsWarning) {
        showMessage("选中的音频存在缺少歌词的记录，请补充歌词或选择长音频模版", "el-message--warning");
        return;
      }
      log.submitted = selected.map(row => row.title);
      setupDialog.hidden = true;
      if (options.agreement) {
        q('[aria-label="统一发布协议"]').hidden = false;
        return;
      }
      if (options.genericOutcome) {
        showMessage("操作成功");
        return;
      }
      const receipts = [];
      for (const row of selected) {
        if (row.title === options.failedTitle) {
          row.status = "发布失败";
          receipts.push([row.title, "发布失败"]);
        } else {
          rows.splice(rows.indexOf(row), 1);
          receipts.push([row.title, "提交审核成功"]);
        }
      }
      if (options.replaceAfterSubmission) for (const row of rows) {
        row.element?.remove();
        row.element = null;
      }
      render();
      if (options.officialOutcome) {
        const failures = receipts.filter(([, status]) => status === "发布失败");
        const successes = receipts.length - failures.length;
        if (failures.length) {
          const reasons = failures.map(([name]) => options.namesOmitted ? "模拟校验失败" : name + ".wav：模拟校验失败");
          if (options.extraFailureName) reasons.push("无关稿件.wav：模拟校验失败");
          showMessage("发布完成，成功" + successes + "条，失败" + failures.length + "条\n失败原因：\n" + reasons.join("\n"),
            "el-message--warning audio-publish-result-message");
        } else {
          showMessage("发布成功，共" + successes + "条", "el-message--success");
        }
        showMessage("操作成功");
        return;
      }
      const showReceipts = () => {
        fillTable(outcomeDialog.querySelector("tbody"), receipts);
        outcomeDialog.hidden = false;
      };
      if (options.slowPublishDialogs) {
        loading.hidden = false;
        setTimeout(() => { showReceipts(); loading.hidden = true; }, 500);
      } else showReceipts();
    };
    q('[aria-label="统一发布协议"] button').onclick = () => { log.acceptedAgreement = true; };
    outcomeDialog.querySelector("button").onclick = () => { outcomeDialog.hidden = true; };
    render();
  });
}
