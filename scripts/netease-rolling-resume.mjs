// Local one-batch helper for an unsaved tab owned by an older Studio process.
// The caller supplies the same offline row parser as the application.
export function resumeRolling(batch, readRows) {
  const assert = (ok,message) => { if (!ok) throw Error(message) }
  const route = () => window === top && location.origin + location.pathname.replace(/\/$/u,"") ===
    "https://music.163.com/musician/artist/manage/album/nalbum/songupload"
  assert(route(),"请切回原普通专辑上传页")
  const id = Symbol.for("rainfall.netease.rolling50.v3")
  if (window[id]) return window[id].show()
  const host = document.createElement("div")
  host.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483646"
  const panel = host.attachShadow({mode:"open"})
  panel.innerHTML = '<style>section{background:#21232d;color:#fff;font:14px/1.6 sans-serif;width:310px;padding:14px;border-radius:10px}button{padding:6px 10px;margin-right:6px;cursor:pointer}</style><section><b>原页 · 滚动歌词 · 保存回读版</b><p role="status"></p><button>选择 TXT 目录并开始</button><button>收起</button></section>'
  const show = () => { if (!host.isConnected) document.body.append(host) }
  const report = message => { panel.querySelector("p").textContent = message }
  const [start,stop] = panel.querySelectorAll("button")
  const maxRetries = 5
  const tries = new Map()
  const verified = new Set()
  const entries = new Map(batch.tracks.map(t=>[t.title,t]))
  const all = (root,selector) => Array.from(root.querySelectorAll(selector))
    .filter(n => n.getClientRects().length && getComputedStyle(n).visibility === "visible")
  const label = n => n.textContent.trim()
  const only = (items,reason) => { assert(items.length === 1, reason); return items[0] }
  const compact = text => text.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/gu,"").replace(/[\s\u200b\ufeff]/gu,"")
  const normalized = text => text.split(/\r?\n/u).map(compact).filter(Boolean).join("\n")
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))
  let running = false
  let stopped = false
  let position = 0
  const guard = () => {
    assert(!stopped && route() && host.isConnected,"已停止，请保留原页")
    const notices = all(document, ".ant-message-notice,.ant-notification-notice,[role=alert]")
    assert(!notices.some(n=>/登录失效|安全验证|操作频繁|操作过于频繁|稍后再试|次数已达|今日上限/u.test(label(n))),"官网要求暂停，请核对提示")
  }
  const until = async (probe,ms,error) => {
    const deadline = Date.now()+ms
    do {
      guard()
      if (probe()) return
      await wait(300)
    } while (Date.now() < deadline)
    throw Error(error)
  }
  const scan = () => {
    guard()
    const musician = only(all(document,".musician-topbar-profile .username"),"请核对音乐人")
    const album = only(all(document,"input.albuminfobar-input"),"请核对专辑")
    assert(label(musician) === batch.artist && (album.value || album.placeholder).trim() === batch.album,"音乐人或专辑不匹配")
    const bars = all(document,'[class*="barCtn--"]')
    assert(entries.size === 50 && bars.length === 50,"原批 50 首不完整")
    const seen = new Set()
    return bars.map((bar,i)=>{
      const track = entries.get(label(only(all(bar,'[class*="barMusicName--"]'),"无法识别曲名")))
      assert(track && !seen.has(track),"出现重名或其他歌曲")
      seen.add(track)
      const box = bar.closest('[class*="container--"]')
      assert(box && box.querySelectorAll('[class*="barMusicName--"]').length === 1,"歌曲详情范围不明确")
      assert(!/文件传输出错|上传失败|上传中|正在上传|解析中|转码中/u.test(label(bar)) &&
        !box.textContent.includes("请在上传有效音频后再填写歌词"),"第"+(i+1)+"首音频未就绪，请先核对补传")
      return {bar,box,track,i}
    })
  }
  const dialogs = () => all(document,'.ant-modal,[role=dialog],.ant-drawer-content').filter(n =>
    !all(n,'.ant-modal,[role=dialog],.ant-drawer-content').length)
  const modal = () => {
    const popup = only(dialogs(),"未找到唯一的滚动歌词制作窗")
    assert(/滚动歌词制作|制作滚动歌词/u.test(label(popup)),"官网出现其他弹窗，已暂停")
    return popup
  }
  function action(root,pattern,allowDisabled=false) {
    const matches = all(root,"button,[role=button],a,span,div").filter(n=>pattern.test(label(n).replace(/\s+/gu,"")))
    const item = only(matches.filter(n=>!matches.some(o=>o!==n && n.contains(o))),"官网操作入口不明确，请核对当前歌曲")
    const button = item.closest("button,[role=button]") || item
    assert(root.contains(button) && (allowDisabled || !button.closest('[disabled],[aria-disabled=true],.ant-btn-loading')),"官网按钮尚不可用")
    return button
  }
  const saved = /^(?:已制作滚动歌词|编辑滚动歌词|修改滚动歌词|重新制作滚动歌词|滚动歌词已保存)$/u
  function hasTimes(text) {
    const lines=text.split(/\r?\n/u).filter(line=>compact(line))
    return lines.length>0 && lines.every(line=>/^\s*\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]/u.test(line))
  }
  function details(track) {
    const {box} = scan().find(r=>r.track === track)
    const title = only(all(box,'input[placeholder*="输入歌曲名"]'),"未确认当前歌曲表单")
    assert(title.value.trim() === track.title,"当前表单歌名不符")
    const field = only(all(box,'[data-schemaform-field="lyricObj"]'),"未找到歌词区域")
    const input = only(all(field,'.ql-editor,textarea'),"未找到歌词框")
    const value = input instanceof HTMLTextAreaElement ? input.value : input.innerText
    return { input, field, value, done:hasTimes(value) || all(field,"span,a,button,div").some(n=>saved.test(label(n))) }
  }
  function timeline(body) {
    const popup = modal()
    const rows = readRows(popup)
    assert(rows.length && rows.map(r=>compact(r.text)).join("\n")===body,"制作窗歌词分行与本曲 TXT 不一致，已停下")
    const timed = rows.filter(r=>r.timed).length
    const busy = !!all(popup,'.ant-spin-spinning,.ant-btn-loading,[aria-busy=true]').length ||
      /正在识别|识别中|正在制作|制作中|匹配中|生成中/u.test(popup.innerText)
    assert(!/识别失败|制作失败|无法识别|生成失败/u.test(popup.innerText),"官网识别失败，保留当前窗口")
    return {popup,timed,total:rows.length,busy}
  }
  const smart = /^智能识别(?:滚动歌词)?$/u
  const save = /^保存(?:滚动歌词)?$/u
  function saveControl(popup) {
    const official=all(popup,'[class*="footer--"] button[class*="buttonSave--"]')
    const button=official.length ? only(official,"制作窗有多个保存按钮") : action(popup,save,true)
    assert(save.test(label(button).replace(/\s+/gu,"")),"滚动歌词保存按钮文案已变化")
    return button.closest('[disabled],[aria-disabled=true],.ant-btn-loading') ? null : button
  }
  const verify = (track,body) => {
    const current = details(track)
    return current.done && normalized(current.value)===body
  }
  async function processTrack(track,source) {
    guard()
    const record = scan().find(r=>r.track===track)
    position = record.i+1
    const body = normalized(source)
    const prefix = "第"+position+"/50 首 · "
    report(prefix+"核对歌词")
    if (!dialogs().length && !all(record.box,'input[placeholder*="输入歌曲名"]').length) {
      action(record.bar,/^详情$/u).click()
      await until(()=>all(record.box,'input[placeholder*="输入歌曲名"]').length,5000,"歌曲详情未展开")
    }
    const {input,value,done} = details(track)
    if (!dialogs().length && done) {
      assert(normalized(value)===body,"官网已保存歌词与同名 TXT 不符")
      return true
    }
    assert(!verified.has(track),"已核对过的歌曲状态变化，请保留原页")
    if (!value.trim() && !dialogs().length) {
      assert(input.isContentEditable && input.matches(".ql-editor"),"歌词框不可编辑")
      input.focus()
      const selection = getSelection()
      selection.selectAllChildren(input)
      assert(document.activeElement===input && input.contains(selection.anchorNode),"编辑焦点已变化")
      document.execCommand("insertText",false,source)
      input.blur()
      await wait(600)
    }
    assert(normalized(details(track).value)===body,"歌词未能按 TXT 分行回读，已保留原页")
    if (!dialogs().length) {
      action(details(track).field,/^制作滚动歌词$/u).click()
      await until(()=>dialogs().length,8000,"滚动歌词制作窗未打开")
    }
    await until(()=>readRows(modal()).length && !all(modal(),".ant-spin-spinning").length,15000,"未读到时间列，请保留制作窗")
    let state=timeline(body)
    let active=state.timed>0
    let clicked=false
    if (!active && !state.busy) {
      const count = tries.get(track)||0
      if (count>=1+maxRetries) return false
      assert(normalized(details(track).value)===body,"填词状态发生变化")
      const button = action(state.popup,smart)
      tries.set(track,count+1)
      clicked=true
      button.click()
    }
    const since=Date.now()
    let idleSince=since
    let stable=0
    while (Date.now()-since < 180000) {
      await wait(400)
      guard()
      state=timeline(body)
      active ||= state.timed>0
      if (state.busy) idleSince=Date.now()
      const count=tries.get(track)||0
      const stage=count>1?"重试 "+(count-1)+"/"+maxRetries+" · ":""
      report(prefix+stage+"已匹配 "+state.timed+"/"+state.total+" 行 · 全批已核对 "+verified.size+" 首")
      stable = !state.busy && state.timed===state.total ? stable+1 : 0
      if (stable>=2) {
        assert(normalized(details(track).value)===body,"保存前本曲发生变化")
        const button = saveControl(state.popup)
        if (!button) {
          report(prefix+"时间点已齐，等待保存按钮启用")
          continue
        }
        report(prefix+"正在点击制作窗保存")
        button.click()
        report(prefix+"已点保存，正在回读本曲")
        await until(()=>!dialogs().length,12000,"点击保存后制作窗仍在，请核对官网提示")
        await until(()=>verify(track,body),12000,"制作窗已关闭，未确认本曲时间码或保存标记，请保留原页")
        await wait(400)
        guard()
        assert(!dialogs().length && verify(track,body),"保存后正文已变化")
        return true
      }
      if (clicked && !active && !state.busy && Date.now()-idleSince>=10000) {
        action(state.popup,smart)
        const close = only(all(state.popup,'[class*="header--"] i.anticon-close,button.ant-modal-close,button[aria-label="关闭"],[role=button][aria-label="关闭"]'),"无法安全关闭制作窗，请保留原页")
        assert(normalized(details(track).value)===body,"歌曲状态已变化")
        close.click()
        await until(()=>!dialogs().length,4000,"制作窗尚未关闭，请核对官网")
        return false
      }
    }
    throw Error("识别已有响应但时间点仍不完整，请保留当前页核对")
  }
  async function run() {
    const rows=scan()
    const dir=await window.showDirectoryPicker({mode:"read"})
    const texts=new Map()
    for (const {track} of rows) {
      guard()
      const file=await (await dir.getFileHandle(track.txt)).getFile()
      assert(file.size===track.bytes,"同名 TXT 文件已变更，请核对目录")
      const bytes=await file.arrayBuffer()
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("")
      assert(hash===track.hash,"同名 TXT 文件已变更，请核对目录")
      const content=new TextDecoder("utf-8",{fatal:true}).decode(bytes).replace(/\r\n?/gu,"\n").trim()
      const lyrics=content.split("\n").map(line=>line.trim()).filter(line=>line && !/^(?:（[^（）]*）|\[[^\]]*\])$/u.test(line))
        .join("\n").replace(/\[(?:声音断裂|换气哽咽|轻声|哭腔)\]/gu,"").replace(/[\u200b\ufeff]/gu,"").trim()
      assert(normalized(lyrics) && lyrics.length<=1000,"原歌词长度异常")
      texts.set(track,lyrics)
    }
    if (dialogs().length) {
      const lines = readRows(modal())
      const body = lines.map(row=>compact(row.text)).join("\n")
      const current=only(rows.filter(row=>normalized(texts.get(row.track))===body),"无法对应当前弹窗，请保留页面核对")
      rows.unshift(...rows.splice(rows.indexOf(current),1))
    }
    for (const {track} of rows) {
      while ((tries.get(track)||0) <= maxRetries) {
        if (await processTrack(track,texts.get(track))) {
          verified.add(track)
          break
        }
        const count=tries.get(track)
        if (count>maxRetries) break
        report("第"+position+"首仍全是横线，重新打开制作窗 · 重试 "+count+"/"+maxRetries)
        await wait(600)
        guard()
      }
    }
    const missing=scan().filter(row=>!verified.has(row.track))
    report(missing.length ? "待核对第 "+missing.map(row=>row.i+1).join("、")+" 首，原页已保留" :
      "50/50 滚动歌词均已逐首核对。已停在上传页。")
  }
  window[id]={show}
  stop.onclick=()=>{ if (running) stopped=true; else host.remove() }
  start.onclick=async()=>{
    if (running) return
    stopped=false
    running=true
    start.disabled=true
    stop.textContent="停止"
    try { await run() }
    catch (e) { report((position?"第"+position+"首 · ":"")+(e.name==="NotFoundError"?"未找到原 TXT，请选原歌曲目录":e.message)) }
    finally { running=false; start.disabled=false; stop.textContent="收起" }
  }
  show()
  try { scan(); report("已核对原批 50 首。先暂停工作坊正在执行的脚本，再选原目录。") }
  catch (error) { report(error.message) }
}
