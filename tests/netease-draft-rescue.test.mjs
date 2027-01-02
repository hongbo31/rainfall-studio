import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { chromium } from "playwright-core"
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs"
import { rescueDraft } from "../scripts/netease-draft-rescue.mjs"

const url = "https://music.163.com/musician/artist/manage/album/nalbum/songupload"
const tracks = Array.from({length:50}, (_,i) => ({ title:"测试"+i, name:"测试"+i+".mp3", size:i+1, modified:1200 }))
const batch = { artist:"模拟", album:"测试专辑", tracks }
let browser
before(async () => { browser = await launchHeadlessChromium(chromium) })
after(async () => { await browser?.close() })

async function fixture(t, mode) {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.route("**/*", route => route.fulfill({contentType:"text/html; charset=utf-8",body:'<!doctype html><body></body>'}))
  await page.goto(url)
  await page.evaluate(({tracks,mode}) => {
    let now = 0
    Date.now = () => now
    const delay = window.setTimeout.bind(window)
    window.setTimeout = (fn, ms) => delay(() => { now += ms; fn() }, 2)
    window.events = []
    document.body.innerHTML = '<div class="musician-topbar-profile"><div class="username">模拟</div></div><input class="albuminfobar-input" disabled placeholder="测试专辑"><input type="file" multiple><button type="button">签约授权</button><button type="button" data-log="btn_web_save_drafts"><span>保存至草稿箱</span></button>'
    document.querySelector("button").onclick = () => events.push("提交")
    document.querySelector("button[data-log]").onclick = () => {
      events.push("草稿")
      const toast = document.createElement("div")
      toast.className = "ant-message-notice"
      toast.textContent = mode === "blocked" ? "歌曲还没上传完或文件传输出错" : "保存成功"
      document.body.append(toast)
    }
    document.querySelector("input[multiple]").onchange = () => events.push("整批")
    const ready = row => {
      row.querySelector(".err").remove()
      row.querySelector("[data-schemaform-field]").innerHTML = '<div class="ql-editor"></div>'
    }
    for (const [i, track] of tracks.entries()) {
      const row = document.createElement("div")
      row.className = "container--test"
      row.innerHTML = '<div class="barCtn--test"><span class="barMusicName--test">'+track.title+'</span><div class="barOps--test"><span class="err">文件传输出错</span><div><button type="button"><span>替换</span></button><input type=file accept="audio/mp3,audio/wav"></div><button type=button>删除</button></div></div><div data-schemaform-field="lyricObj">请在上传有效音频后再填写歌词</div>'
      document.body.append(row)
      if (mode === "batch" ? i === 0 || i > 36 : i !== 1) ready(row)
      row.querySelector("input").onchange = e => {
        const files = e.target.files
        events.push(files.length === 1 && files[0].name === track.name ? i : "错配")
        if (mode === "persistent") return
        if (mode === "busy") {
          row.querySelector(".err").textContent = "正在上传"
          delay(() => ready(row), 120)
          return
        }
        ready(row)
        document.body.append(row)
      }
    }
    if (mode === "duplicate") document.querySelector(".barMusicName--test").textContent = tracks[1].title
    if (mode === "modal") document.body.insertAdjacentHTML("beforeend", "<div role=dialog>提示</div>")
    if (mode === "other") document.querySelector(".username").textContent = "另一账号"
    if (mode === "partial") document.querySelector(".container--test").remove()
    if (mode === "wrongInput") document.querySelector(".err").parentElement.querySelector("input").multiple = true
    if (mode === "pending") document.querySelector(".err").textContent = "正在上传"
    let count = 0
    window.showDirectoryPicker = async () => ({
      async getFileHandle(name) {
        const index = tracks.findIndex(t => t.name === name)
        count++
        if (mode === "recovered" && count === 2) ready(document.querySelectorAll(".container--test")[1])
        return { getFile: async () => new File([new Uint8Array(index+1)], name, { lastModified:mode === "changed" ? 1350 : 1200 }) }
      }
    })
  },{tracks,mode})
  const run = () => page.evaluate("("+rescueDraft.toString()+")("+JSON.stringify(batch)+")")
  await run()
  await run()
  const button = page.getByRole("button",{name:"选择歌曲目录并补传"})
  const status = page.getByRole("status")
  const events = () => page.evaluate(() => window.events)
  return {page,run,button,status,events}
}

test("50 首中 36 首失败，列表重排仍只替换对应的 36 个单曲入口，保存一次",async t => {
  const {button,status,events} = await fixture(t,"batch")
  await button.click()
  await status.getByText(/官网已确认草稿保存成功/).waitFor({timeout:5000})
  assert.deepEqual(await events(),[...Array.from({length:36},(_,i)=>i+1),"草稿"])
})
test("同一行持续报错，重复运行仍共用三次预算，禁止保存",async t => {
  const {button,status,events,run} = await fixture(t,"persistent")
  await button.click()
  await status.getByText(/已重试 3 次/).waitFor({timeout:5000})
  await run()
  await button.click()
  await status.getByText(/未保存/).waitFor({timeout:5000})
  assert.deepEqual(await events(),[1,1,1])
})
for (const [mode, result, expected] of [
  ["other",/账号或专辑/,[]], ["partial",/并非原批/,[]], ["modal",/官网弹窗/,[]], ["wrongInput",/单曲替换入口/,[]],
  ["changed",/文件名、大小/,[]], ["duplicate",/重复曲名/,[]], ["recovered",/官网已确认/,["草稿"]],
  ["busy",/官网已确认/,[1,"草稿"]], ["blocked",/保存受阻/,[1,"草稿"]]
]) {
  test(mode,async t => {
    const {button,status,events} = await fixture(t,mode)
    if (!["duplicate","other","partial"].includes(mode)) await button.click()
    await status.getByText(result).waitFor({timeout:5000})
    assert.deepEqual(await events(),expected)
  })
}
test("未完成上传不会触发替换，停止时不点保存",async t => {
  const {page,status,events} = await fixture(t,"pending")
  await page.getByRole("button",{name:"等待就绪并保存草稿"}).click()
  await page.getByRole("button",{name:"停止"}).click()
  await status.getByText(/已停止/).waitFor({timeout:5000})
  assert.deepEqual(await events(),[])
})
