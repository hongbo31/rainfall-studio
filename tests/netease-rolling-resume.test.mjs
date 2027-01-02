import assert from "node:assert/strict"
import { test } from "node:test"
import { chromium } from "playwright-core"
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs"
import { rollingLines } from "../src/main/netease/rolling-lines.ts"
import { resumeRolling } from "../scripts/netease-rolling-resume.mjs"

const data=Array.from({length:50},(_,i)=>({title:"测试行"+(i+1),txt:"测试行"+i+".txt"}))
const body=i=>"测试甲"+i+"\n测试乙"+i
const batch={artist:"测试人",album:"原专辑",tracks:data}
for(const t of data) {
  const text=body(data.indexOf(t))
  t.bytes=new TextEncoder().encode(text).length
  t.hash=Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex")
}

// Synthetic, offline only. Start with #3 already open, #1 and #2 previously saved.
async function fixture(t,mode) {
  const browser=await launchHeadlessChromium(chromium)
  t.after(()=>browser.close())
  const page=await browser.newPage({offline:true})
  await page.route("**/*",route=>route.fulfill({contentType:"text/html; charset=utf-8",body:"<!doctype html><body></body>"}))
  await page.goto("https://music.163.com/musician/artist/manage/album/nalbum/songupload")
  await page.evaluate(({batch,mode})=>{
    const delay=setTimeout
    let now=0
    Date.now=()=>now
    window.setTimeout=(fn,n)=>delay(()=>{now+=n;fn()},mode==="cancel"?20:1)
    window.records={attempts:[],saved:[],forbidden:[]}
    const html=(parent,s)=>{
      parent.insertAdjacentHTML("beforeend",s)
      return parent.lastElementChild
    }
    html(document.body,'<div class="musician-topbar-profile"><span class="username">测试人</span></div><input class="albuminfobar-input" placeholder="原专辑">')
    for (const name of ["下一步","签约授权","保存至草稿箱","保存","删除","替换"]) {
      html(document.body,"<button>"+name+"</button>").onclick=()=>records.forbidden.push(name)
    }
    const source=i=>"测试甲"+i+"\n测试乙"+i
    window.showDirectoryPicker=async()=>({getFileHandle:async name=>{
      const index=batch.tracks.findIndex(r=>r.txt===name)
      return {getFile:()=>new File([mode==="changed" && index===49?"其他":source(index)],name)}
    }})
    for(const [i,track] of batch.tracks.entries()) {
      const box=html(document.body,'<div class="container--test"><div class="barCtn--test"><span class="barMusicName--test"></span><a>详情</a></div><form><input placeholder="输入歌曲名"><div data-schemaform-field="lyricObj"><div class="ql-editor" contenteditable="true"></div><a>制作滚动歌词</a></div></form></div>')
      box.querySelector("span").textContent=track.title
      box.querySelector("input").value=track.title
      const editor=box.querySelector(".ql-editor")
      if(i<=2) editor.innerText=source(i)
      if(i<2) editor.innerText=source(i).split("\n").map((text,k)=>"[00:0"+k+".000]"+text).join("\n")
      const edit=box.querySelector("form a")
      // The studio keeps the creation link even when every editor line is timestamped.
      if(i>2) box.querySelector("form").hidden=true
      box.querySelector("a").onclick=()=>{box.querySelector("form").hidden=false}
      edit.onclick=()=>{
        const modal=html(document.body,'<div class="ant-modal"><h3>滚动歌词制作</h3><p>00:00.000 / 04:53.568</p><button aria-label="关闭">×</button><button>智能识别滚动歌词</button><div><span>–</span><span></span></div><div><span>–</span><span></span></div><button>保 存</button></div>')
        const [close,recognize,save]=modal.querySelectorAll("button")
        const rows=modal.querySelectorAll("div")
        for (const [k,row] of rows.entries()) row.lastChild.textContent=source(i).split("\n")[k]
        close.onclick=()=>modal.remove()
        recognize.onclick=()=>{
          records.attempts.push(i+1)
          if(i===2 && mode!=="cancel" && (mode==="idle" || records.attempts.length<=5)) {
            recognize.className="ant-btn-loading"
            delay(()=>recognize.className="",5)
            return
          }
          if (mode==="recover" && i===3 && records.attempts.filter(n=>n===4).length===1) return
          rows[0].firstChild.textContent="00:01.000"
          if(mode==="cancel")return
          if (i===2) {
            const list=html(modal,'<ul class="lyricList--site"></ul>')
            for (const row of rows) {
              const line=html(list,'<li class="lyricItem--site"><div class="time--site"></div><div class="lyric--site"></div></li>')
              line.lastChild.textContent=row.lastChild.textContent
              line.firstChild.innerHTML='00:0<span>1.000</span>'
              row.remove()
            }
            html(modal,'<div class="footer--site"><button>预 览</button></div>').append(save)
            save.className="ant-btn buttonSave--site"
            save.innerHTML="<span>保 存</span>"
            save.disabled=true
            delay(()=>{save.disabled=false},80)
          }
          delay(()=>{rows[1].firstChild.textContent="00:02.000"},12)
        }
        save.onclick=()=>{
          if(rows[1].firstChild.textContent==="–") records.forbidden.push("空行")
          records.saved.push(i+1)
          modal.remove()
          if (i===2) editor.innerText=source(i).split("\n").map((line,k)=>"[00:0"+(k+1)+".000]"+line).join("\n")
          else edit.textContent="编辑滚动歌词"
        }
      }
      if(i===2)edit.click()
    }
  },{batch,mode})
  await page.evaluate("("+resumeRolling.toString()+")("+JSON.stringify(batch)+","+rollingLines.toString()+")")
  const status=page.getByRole("status")
  await page.getByRole("button",{name:"选择 TXT 目录并开始"}).click({timeout:3000})
  return {page,status,record:()=>page.evaluate(()=>window.records)}
}

for(const mode of ["recover","idle","changed","cancel"]) {
  test("原页 50 首逐一制作滚动歌词 "+mode,{timeout:65000},async t=>{
    const {page,status,record}=await fixture(t,mode)
    if(mode==="cancel"){
      await status.getByText(/已匹配 1/).waitFor({timeout:4000})
      await page.getByRole("button",{name:"停止"}).click()
    }
    const result={recover:/50\/50 滚动歌词/,idle:/待核对第 3 首/,changed:/同名 TXT 文件已变更/,cancel:/已停止/}
    await status.getByText(result[mode]).waitFor({timeout:53000}).catch(async()=>assert.fail(await status.textContent()))
    if (mode==="idle") {
      await page.getByRole("button",{name:"选择 TXT 目录并开始"}).click()
      await status.getByText(result.idle).waitFor({timeout:10000})
    }
    const {attempts,saved,forbidden}=await record()
    assert.deepEqual(forbidden,[])
    const remaining=Array.from({length:47},(_,i)=>i+4)
    if(mode==="changed" || mode==="cancel"){
      assert.deepEqual(attempts,mode==="changed"?[]:[3])
      assert.deepEqual(saved,[])
    }else{
      assert.deepEqual(attempts,[...Array(6).fill(3),...(mode==="recover"?[4]:[]),...remaining])
      assert.deepEqual(saved,mode==="idle"?remaining:[3,...remaining])
    }
  })
}
