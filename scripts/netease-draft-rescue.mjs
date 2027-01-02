// Self-contained for a DevTools snippet in the original unsaved upload tab.
export function rescueDraft(batch) {
  "use strict"
  const { artist, album, tracks } = batch
  const url = "https://music.163.com/musician/artist/manage/album/nalbum/songupload"
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const onUploadPage = () => window === top && location.origin + location.pathname.replace(/\/$/, "") === url
  check(onUploadPage(), "请在原网易音乐人普通专辑上传页运行")
  const key = Symbol.for("rainfall.netease.unsaved50.v1")
  if (window[key]) return window[key].show()

  const all = (root, selector) => Array.from(root.querySelectorAll(selector))
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible"
  const title = node => node.textContent.trim()
  const unique = (items, error) => {
    check(items.length === 1, error)
    return items[0]
  }
  const byTitle = new Map(tracks.map(track => [track.title, track]))
  check(artist && album && tracks.length === 50 && byTitle.size === 50, "原批清单不完整")
  for (const track of tracks) {
    check(track.name && !/[\\/]/u.test(track.name) && track.size > 0 && Number.isFinite(track.modified), "文件清单异常")
    check(!byTitle.has(track.name) || byTitle.get(track.name) === track, "文件名有歧义")
    byTitle.set(track.name, track)
  }
  const attempts = new Map()
  const nextTry = new Map()
  const complete = new Set()
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  let running = false
  let savedRequested = false
  let stop = false
  const host = document.createElement("div")
  host.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483646"
  const panel = host.attachShadow({mode:"open"})
  panel.innerHTML = '<style>section{background:#20242c;color:white;padding:14px;width:300px;border-radius:10px;font:14px/1.6 sans-serif;box-shadow:0 2px 12px #0004}p{margin:6px 0;overflow-wrap:anywhere}button{font:inherit;cursor:pointer;padding:5px 10px;margin:5px 6px 0 0;border-radius:6px;border:0}button:disabled{opacity:.6}</style><section><b>网易云 · 原批 50 首补传</b><p role="status"></p><button type="button">选择歌曲目录并补传</button><button type="button">收起</button></section>'
  const [start, close] = all(panel,"button")
  const report = message => { panel.querySelector("p").textContent = message }
  const show = () => { if (!host.isConnected) document.body.append(host) }

  function scan() {
    check(onUploadPage() && host.isConnected && !stop, "已停止，原页和重试计数保留")
    const user = unique(all(document, ".musician-topbar-profile .username").filter(visible), "未确认当前音乐人")
    const field = unique(all(document, "input.albuminfobar-input").filter(visible), "未确认当前专辑")
    check(title(user) === artist && (field.value || field.placeholder).trim() === album, "账号或专辑不匹配，已停止")
    const rows = all(document, '[class*="barCtn--"]').filter(visible)
    const seen = new Set()
    check(rows.length === 50, "当前列表并非原批 50 首，已停止")
    return rows.map((row, index) => {
      const label = unique(all(row, '[class*="barMusicName--"]'), "无法核对歌曲名")
      const track = byTitle.get(title(label))
      check(track && !seen.has(track), "出现陌生或重复曲名，已停止")
      seen.add(track)
      const ops = unique(all(row, '[class*="barOps--"]'), "找不到歌曲操作栏")
      const errors = all(ops,"span").filter(n => visible(n) && title(n) === "文件传输出错")
      const busy = /上传中|正在上传|传输中|排队|等待上传|解析中|转码中|校验中|处理中|\d+\s*%/u.test(title(row).replace(title(label), "")) ||
        all(row,'[aria-busy=true],.ant-spin-spinning,.ant-progress-status-active,[role=progressbar]:not([aria-valuenow="100"])').some(visible)
      const editor = row.closest('[class*="container--"]')?.querySelector('[data-schemaform-field="lyricObj"]')
      const ready = !errors.length && !busy && !!editor?.querySelector(".ql-editor") &&
        !/出错|失败|异常/u.test(title(ops)) &&
        !editor.textContent.includes("请在上传有效音频后再填写歌词")
      return { track, ops, index, failed: errors.length === 1 && !busy, ready }
    })
  }

  function originalInput(ops) {
    const button = unique(all(ops, "button").filter(n => visible(n) && title(n) === "替换"), "未找到原行替换按钮")
    const input = unique(all(button.parentElement, 'input[type=file][accept*="audio"]:not([multiple])'), "未找到单曲替换入口")
    check(!button.disabled && !input.disabled && !button.closest('[aria-disabled=true]'), "替换入口不可用")
    return input
  }

  async function readFile(directory, track) {
    let file
    try {
      const handle = await directory.getFileHandle(track.name)
      file = await handle.getFile()
    } catch {
      throw new Error("无法读取原文件，请重新选择原歌曲目录")
    }
    check(file.name === track.name && file.size === track.size && Math.abs(file.lastModified - track.modified) <= 2,
      "文件名、大小或修改时间与原批不一致，请核对原目录")
    return file
  }

  async function replace(directory, track) {
    const file = await readFile(directory, track)
    // Re-resolve after every await. Never dispatch to an old index or a recovered row.
    const current = scan().find(item => item.track === track)
    if (!current?.failed || complete.has(track)) return
    const count = (attempts.get(track) || 0) + 1
    if (count > 3) return
    check(!all(document,'[role=dialog],.ant-modal').some(visible), "请先核对官网弹窗，补传已暂停")
    const input = originalInput(current.ops)
    const data = new DataTransfer()
    data.items.add(file)
    input.value = ""
    input.files = data.files
    check(input.files.length === 1 && input.files[0].name === track.name, "浏览器未接受单曲文件")
    attempts.set(track, count)
    nextTry.set(track, Date.now() + 10000 * 2 ** (count - 1))
    report("第 " + (current.index + 1) + " 首 · 第 " + count + "/3 次替换，等待官网更新")
    input.dispatchEvent(new Event("change", { bubbles:true }))
  }

  async function save() {
    const button = unique(all(document,'button[type=button][data-log*="btn_web_save_drafts"]')
      .filter(n => visible(n) && title(n) === "保存至草稿箱"), "未确认保存至草稿箱按钮，请手动核对")
    check(!button.disabled && !button.matches('[aria-disabled=true],.ant-btn-loading') &&
      !all(document,'[role=dialog],.ant-modal,.ant-spin-spinning').some(visible), "请检查官网弹窗和草稿按钮")
    const notices = () => all(document,'.ant-message-notice, .ant-notification-notice, [role=alert], [role=status], .ant-modal').filter(visible).map(title)
    const previous = new Set(notices())
    check(!savedRequested && scan().every(r => r.ready), "歌曲状态已变化，请核对")
    savedRequested = true
    report("已点保存至草稿箱，等待官网确认。请保留原页。")
    button.click()
    for (let i = 0; i < 100; i++) {
      await sleep(200)
      const fresh = notices().filter(s => !previous.has(s))
      if (fresh.some(s => /出错|失败|未完成|未上传|异常|请先|还没|上传中/u.test(s))) {
        report("官网提示保存受阻，请保留原页并核对提示。")
        return
      }
      if (fresh.some(s => /^(?:保存成功|保存至草稿箱成功|保存到草稿箱成功|已保存至草稿箱|已保存到草稿箱|草稿保存成功|保存草稿成功)[！!。]?$/u.test(s))) {
        report("50 首音频就绪，官网已确认草稿保存成功。")
        return
      }
    }
    report("已点一次保存，未确认官网回执。请保留原页并核对草稿箱。")
  }

  async function run() {
    const initial = scan()
    for (const row of initial) if (row.ready) complete.add(row.track)
    const targets = new Set(initial.filter(r => r.failed && !complete.has(r.track) && (attempts.get(r.track) || 0) < 3).map(r => r.track))
    let directory
    if (targets.size) {
      check(typeof window.showDirectoryPicker === "function", "此浏览器不支持选择目录，请保留原页")
      directory = await window.showDirectoryPicker({mode:"read"})
      for (const track of targets) {
        check(!stop, "补传已停止")
        report("正在核对原文件 · " + track.title)
        await readFile(directory, track)
      }
    }
    let stableSince = 0
    const deadline = Date.now() + 60 * 60 * 1000
    while (Date.now() < deadline) {
      const rows = scan()
      const now = Date.now()
      for (const row of rows) if (row.ready) complete.add(row.track)
      const pending = rows.filter(row => !row.ready)
      if (!pending.length) {
        if (!stableSince) stableSince = now
        report("50 首音频已就绪，正在复核后保存草稿")
        if (now - stableSince >= 4000) return save()
      } else {
        stableSince = 0
        const failed = pending.filter(r => r.failed && targets.has(r.track) && !complete.has(r.track))
        const available = failed.filter(r => (attempts.get(r.track) || 0) < 3)
        const next = available.find(r => now >= (nextTry.get(r.track) || 0))
        const uploading = pending.filter(r => !r.failed)
        const readyCount = 50 - pending.length
        if (next && uploading.filter(r => attempts.has(r.track)).length < 2) {
          await replace(directory, next.track)
        } else if (pending.every(r => r.failed && now >= (nextTry.get(r.track) || 0)) && !available.length) {
          const exhausted = failed.filter(r => attempts.get(r.track) === 3)
          report("未保存，仍报错 " + pending.length + " 首，其中 " + exhausted.length + " 首已重试 3 次。请保留原页。")
          return
        } else {
          report("已就绪 " + readyCount + "/50，等待官网更新 · 仍报错 " + (pending.length - uploading.length) + " 首")
        }
      }
      await sleep(1000)
    }
    report("等待超时，请保留原页核对上传状态。")
  }

  window[key] = { show }
  close.onclick = () => {
    if (running) stop = true
    else host.remove()
  }
  start.onclick = async () => {
    if (running || savedRequested) return
    running = true
    start.disabled = true
    close.textContent = "停止"
    stop = false
    try {
      await run()
    } catch (error) {
      report(error.name === "AbortError" ? "已取消选择目录" : error.message)
    } finally {
      running = false
      start.disabled = savedRequested
      close.textContent = "收起"
    }
  }
  show()
  try {
    const count = scan().filter(r => r.failed).length
    report("已核对 50 首 · 当前报错 " + count + " 首。全部就绪后只保存草稿。")
    if (!count) start.textContent = "等待就绪并保存草稿"
  } catch (error) {
    report(error.message)
    start.textContent = "重新核对"
  }
}
