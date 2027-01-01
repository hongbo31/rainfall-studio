import { z } from "zod";
import type { ArtistMusicType, ArtistSongAttribute } from "./local-artist";
import type { FanqieAuthorizationPreference } from "./fanqie";

export const fanqieDownloadBatchLimit = 200;
export const fanqieRecycledRejectionIssue = "FANQIE_SUBMISSION_VALIDATION_REJECTED";
export const fanqieOriginalSingerSchema = z.string().trim().min(1).max(40);
export const fanqieOriginalWorkIdSchema = z.string().trim().regex(/^[1-9]\d{4,24}$/u);
export const fanqieDirectoryPreferencesSchema = z.strictObject({
  limit: z.number().int().min(1).max(fanqieDownloadBatchLimit),
  signContract: z.boolean(),
});
export type FanqieDirectoryPreferences = z.infer<typeof fanqieDirectoryPreferencesSchema>;
export const defaultFanqieDirectoryPreferences: FanqieDirectoryPreferences = { limit: fanqieDownloadBatchLimit, signContract: true };

export type FanqieDirectoryRelease = {
  musicType: ArtistMusicType;
  songAttribute: ArtistSongAttribute;
  ai: boolean;
  proofRequired: boolean;
  contractMode?: FanqieAuthorizationPreference["mode"];
  originalSinger?: string;
  originalWorkId?: string;
};
export const defaultFanqieDirectoryRelease: FanqieDirectoryRelease = {
  musicType: "original", songAttribute: "original", ai: true, proofRequired: false,
};

export const fanqieDownloadIssues: Record<string, string> = {
  FANQIE_BROWSER_HTTP_RESPONSE_FAILED: "番茄页面返回了异常 HTTP 响应，已暂停操作；请查看日志中的 browserCode 和 httpStatus（平台未提供状态码时会留空）。",
  FANQIE_BROWSER_NETWORK_CHANGED: "操作期间网络发生切换，番茄页面请求中断；请检查网络后核对官网状态再继续。",
  FANQIE_BROWSER_NETWORK_DISCONNECTED: "设备网络已断开或浏览器网络暂不可用；请恢复网络并核对官网状态。",
  FANQIE_BROWSER_DNS_FAILED: "无法解析番茄域名；请检查网络、DNS 或代理设置。",
  FANQIE_BROWSER_CERTIFICATE_FAILED: "番茄页面的 HTTPS 证书校验失败；请检查系统时间、网络代理或证书配置。",
  FANQIE_BROWSER_PROXY_FAILED: "无法通过当前代理连接番茄；请检查代理设置后核对官网状态。",
  FANQIE_BROWSER_NAVIGATION_ABORTED: "番茄页面导航被中断；请查看执行日志中的失败步骤和 browserCode。",
  FANQIE_BROWSER_NETWORK_FAILED: "番茄页面网络连接失败或超时；请查看执行日志中的 browserCode 并核对官网状态。",
  FANQIE_BROWSER_OPERATION_FAILED: "番茄浏览器操作失败；请查看执行日志中的步骤、browserCode 和脱敏错误信息。",
  FANQIE_METADATA_READBACK_REQUIRED: "番茄歌曲信息回读不一致；请查看执行日志中的歌曲序号和具体字段，核对后再继续。",
  FANQIE_BROWSER_NAVIGATION_TIMEOUT: "番茄页面导航超时；请查看执行日志中的导航操作和超时预算，并核对页面是否正常打开。",
  FANQIE_BROWSER_LOCATOR_TIMEOUT: "番茄页面等待控件超时；请查看执行日志中的等待控件类型、步骤和超时预算。",
  FANQIE_BROWSER_RESPONSE_TIMEOUT: "番茄页面等待网络响应超时；请查看执行日志中的请求等待步骤，并核对官网状态后再继续。",
  FANQIE_BROWSER_TIMEOUT: "番茄页面操作超时；请查看执行日志中的失败步骤并核对官网状态。",
  FANQIE_BROWSER_PAGE_CLOSED: "番茄工作页面已关闭，自动化已暂停；请重新打开工作窗口并核对官网状态。",
  DOWNLOAD_ROOT_REQUIRED: "请先在配置中心设置下载目录。",
  DOWNLOAD_ROOT_INVALID: "下载目录不可用，请在配置中心重新选择本地文件夹。",
  DOWNLOAD_ROOT_UNAVAILABLE: "读不到下载目录，请检查磁盘连接和目录权限。",
  DOWNLOAD_ROOT_CHANGED: "下载目录已变化，请在配置中心重新选择。",
  DOWNLOAD_FOLDER_UNAVAILABLE: "无法读取歌手目录，请检查目录权限。",
  FANQIE_DOWNLOAD_ACCOUNT_REQUIRED: "请选择一个番茄音乐发布账号。",
  FANQIE_DOWNLOAD_ACCOUNT_AMBIGUOUS: "多个番茄账号使用相同的目录前缀，请先区分账号名称。",
  FANQIE_DOWNLOAD_ACCOUNT_FOLDER_NOT_FOUND: "下载根目录下没有当前番茄账号对应的歌曲文件夹；请确认下载目录选的是账号/歌手文件夹的上一级目录。",
  FANQIE_DOWNLOAD_ARTIST_FOLDER_NOT_RECOGNIZED: "找到了当前番茄账号的目录，但没有匹配到本地艺人目录；请核对账号的风格模板和歌手文件夹名称。",
  FANQIE_DOWNLOAD_AUDIO_NOT_FOUND: "找到账号和歌手目录，但没有识别到可转换的音频；支持 MP3、WAV、FLAC、M4A、AAC、OGG、OPUS、WMA、AIFF、APE、AC3、AMR、CAF、DTS、WV、TTA、TAK、AU、VOC 等常见格式。",
  FANQIE_DOWNLOAD_SCAN_FAILED: "下载目录扫描没有完成，请打开扫描日志查看停在哪个步骤。",
  FANQIE_DOWNLOAD_FILE_INVALID: "材料文件不可读取，请检查目录中的实际文件。",
  FANQIE_DOWNLOAD_MATERIALS_AMBIGUOUS: "同一首歌匹配到多个材料文件，请核对目录。",
  FANQIE_DOWNLOAD_SINGER_AMBIGUOUS: "目录可能对应多位同名歌手，请核对账号的风格模板。",
  FANQIE_DOWNLOAD_SAME_TITLE: "旧版扫描曾因歌名重复跳过；重新扫描时会按音频区分歌曲。",
  FANQIE_DOWNLOAD_COVER_REQUIRED: "缺少对应的 JPG 或 PNG 封面。",
  FANQIE_DOWNLOAD_COVER_API_REQUIRED: "缺少封面，且配置中心尚未设置可用的默认图像 API。",
  FANQIE_DOWNLOAD_COVER_GENERATION_FAILED: "自动生成封面失败，请查看执行日志中的歌曲和图像服务错误。",
  FANQIE_DOWNLOAD_SIDECAR_WRITE_FAILED: "无法在音频所在目录写入封面或 TXT，请检查目录权限。",
  FANQIE_DOWNLOAD_LYRICS_REQUIRED: "没有对应 TXT 歌词时会跳过歌词上传。",
  FANQIE_DOWNLOAD_PROOF_REQUIRED: "缺少该歌曲的版权证明。请放入同目录，使用「歌曲名_版权证明」命名。",
  FANQIE_DOWNLOAD_PROOF_INVALID: "版权证明支持 ZIP、JPG、JPEG、PNG、BMP、PDF，且须为不超过 200 MB 的非空文件。",
  FANQIE_DOWNLOAD_ORIGINAL_SINGER_REQUIRED: "请在账号管理为翻唱配置原唱。",
  FANQIE_DOWNLOAD_ORIGINAL_WORK_REQUIRED: "请在账号管理为多版本歌曲配置关联原作品 ID。",
  FANQIE_ORIGINAL_SINGER_UNVERIFIED: "番茄未确认当前歌曲的原唱，请查看执行日志。",
  FANQIE_ORIGINAL_WORK_UNVERIFIED: "番茄未确认关联原作品，请核对作品 ID 和多版本发布权限。",
  FANQIE_DOWNLOADS_CHANGED: "目录材料或账号设置已变化，请重新扫描并确认。",
  FANQIE_DOWNLOADS_EMPTY: "下载目录中没有找到可识别的音频；支持 MP3、WAV、FLAC、M4A、AAC、OGG、OPUS、WMA、AIFF、APE 等常见格式。",
  FANQIE_DOWNLOADS_NONE_READY: "歌曲已扫描，但没有通过材料检查和音频重复核对的歌曲；请查看逐首阻断原因。",
  FANQIE_AUDIO_ALREADY_RECORDED: "这份音频已有已确认投稿记录；系统按音频内容防重复，不会因歌名相同阻止不同音频。",
  FANQIE_DOWNLOAD_UPLOAD_NOT_CONFIRMED: "上次上传未走到确认，已核对为未上传。可以重新扫描后执行。",
  FANQIE_TITLE_INVALID: "歌名不能为空，且须在 50 字以内。",
  FANQIE_CONFIGURATION_REQUIRED: "请在平台管理打开「番茄音乐 → 执行」，选择该账号并补齐发布设置。",
  FANQIE_CONFIGURATION_CHANGED: "账号的署名或签约配置已变化，请先核对已上传作品，再重新扫描剩余歌曲。",
  FANQIE_LYRICS_INVALID: "歌词须为非空 UTF-8 文本。",
  FANQIE_AUDIO_FORMAT: "音频须为 WAV 或 MP3，且不超过 200 MB。",
  FANQIE_AUDIO_ENCRYPTED_SOURCE: "检测到加密音频源文件（如 NCM、QMC、KGM、KWM）；请从来源平台导出未加密音频后再上传。",
  FANQIE_AUDIO_PROPERTIES: "请检查音频时长、双声道和采样率。",
  FANQIE_COVER_FORMAT: "封面须为 JPG 或 PNG，且不超过 10 MB。",
  FANQIE_COVER_DIMENSIONS: "请使用正方形封面。",
  FANQIE_ARTIST_NAME_NOT_FOUND: "番茄合作艺人列表中找不到对应署名，请核对歌曲行显示的艺人名称。",
  FANQIE_ARTIST_NAME_AMBIGUOUS: "番茄合作艺人中有多个同名署名，请先在官网核对。",
  FANQIE_ARTIST_SEARCH_UNVERIFIED: "番茄合作艺人搜索未能核对，请检查账号登录后重试。",
  FANQIE_AUTHOR_NOT_FOUND: "番茄上传表单未返回匹配的艺人，请查看日志中的歌曲序号和署名字段。",
  FANQIE_AUTHOR_SEARCH_UNVERIFIED: "番茄上传表单的艺人搜索词未能稳定写入，系统没有选择候选项；请核对词作者、曲作者或歌手署名后重试。",
  FANQIE_AUTHOR_SEARCH_TIMEOUT: "番茄艺人候选未能稳定加载，系统没有选择艺人；请核对登录和网络，并查看日志中的歌曲序号、署名、搜索框读回及候选数量。",
  FANQIE_AUTHOR_AMBIGUOUS: "番茄上传表单返回了多个同名艺人，无法唯一识别；请核对风格模板中的名称和头像。",
  FANQIE_AUTHOR_AVATAR_UNVERIFIED: "同名艺人的头像信息未能从当前番茄账号读回，已停止选择；请确认登录账号和艺人信息页面可正常加载。",
  FANQIE_AUTHOR_AVATAR_AMBIGUOUS: "同名艺人头像与风格模板未能唯一匹配，已停止选择；请核对风格模板中的头像是否一致。",
  FANQIE_AUTHOR_OPTION_UNVERIFIED: "番茄艺人候选的选择控件已变化，未完成选取；请核对署名后重试。",
  FANQIE_AUTHOR_DETAILS_CHANGED: "番茄艺人详情未按预期打开或内容已变化，未确认该歌手；请查看执行记录中的署名步骤。",
  FANQIE_AUTHOR_READBACK_REQUIRED: "番茄表单未能读回刚选择的艺人，已停止后续上传；请核对该歌曲署名。",
  FANQIE_AUTHOR_RETRY_CONTROL_UNVERIFIED: "番茄艺人加载失败提示未能安全点击，已暂停该歌曲，请在页面核对下拉框。",
  FANQIE_AUTHOR_LOAD_RETRIES_EXHAUSTED: "番茄艺人下拉框加载失败，已重试 3 次仍未恢复，请查看执行日志。",
  FANQIE_SINGER_ID_UNVERIFIED: "番茄页面显示了歌手候选，但未能确认其艺人 ID 与本批核对结果一致；请核对该歌曲署名和番茄艺人列表。",
  FANQIE_OFFICIAL_RECORD_ALREADY_EXISTS: "官网在本次上传后出现同名新作品，尚不能确认是否为这份音频；请核对投稿回执。",
  FANQIE_RECONCILIATION_REQUIRED: "歌曲的上传状态未能安全核对，已暂停以避免重复投稿；请查看执行日志中的歌曲名称和失败阶段，并核对番茄官网。",
  FANQIE_PREPARED_MATERIAL_EXPIRED: "上传临时素材已过期。请先核对番茄官网作品记录；确认上传后的未知结果不会自动重投。",
  FANQIE_UPLOAD_EDITOR_OPEN: "该账号仍有上传编辑页打开。请先核对原页面，处理未提交草稿后关闭编辑页，再核对投稿状态；不会自动重复上传。",
  FANQIE_VISIBLE_EDITOR_OPEN: "番茄工作窗口仍有登录、上传或签约页面。请先处理该页面，再运行后台自动化。",
  FANQIE_AUDIO_JOB_PENDING: "同一账号下检测到这份音频的未决上传记录。请核对这份音频的投稿状态；歌名重复本身不会触发此拦截。",
  FANQIE_DUPLICATE_AUDIO_PENDING: "检测到同一账号、同一份音频的未决上传任务，请核对原任务和官网记录；不同音频即使歌名相同仍可上传。",
  FANQIE_RETRY_SCOPE_CHANGED: "歌曲或原任务状态已变化，未重新上传；请重新核对官网投稿记录。",
  FANQIE_RETRY_CONFIRMATION_REQUIRED: "请先确认官网没有该歌曲后再重试。",
  FANQIE_PENDING_RECEIPT_NOT_FOUND: "当前计划没有可释放的未决回执。",
  FANQIE_RELEASE_SCOPE_CHANGED: "歌曲、账号或原上传任务已变化，未释放回执；请刷新计划详情后重新核对。",
  FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY: "本地未决回执已释放；请返回计划列表点击“立刻执行”重新扫描并上传。",
  FANQIE_AUTHORIZATION_RECONCILIATION_REQUIRED: "请在番茄账号窗口核对已有合同。",
  FANQIE_AUTHORIZATION_WORK_MISMATCH: "合同作品与本批回执不一致，请在番茄账号窗口核对。",
  FANQIE_CATALOG_INCOMPLETE: "番茄作品列表未读全，请核对登录状态后再读。",
  FANQIE_CATALOG_LOOKUP_LOGIN_REQUIRED: "番茄登录已失效，请在该账号的专属窗口重新登录。",
  FANQIE_CATALOG_LOOKUP_FAILED: "本批作品查询失败，请检查番茄账号连接后重试。",
  FANQIE_CATALOG_LOOKUP_UNVERIFIED: "番茄未返回可核对的本批作品结果，请查看执行日志。",
  FANQIE_CATALOG_LOOKUP_TOO_BROAD: "官网返回的同名或相近作品过多，请使用更具体的歌名后重新扫描。",
  FANQIE_DIRECTORY_TAB_NOT_READY: "请先核对当前番茄页面，并将工作标签页切换到创作首页。",
  FANQIE_ACCOUNT_FRAME_UNAVAILABLE: "无法在当前番茄标签页核对账号，请重新打开创作首页。",
  FANQIE_FINISHED_RELEASE_UNVERIFIED: "未找到成品发行卡片中的发布作品入口，请查看执行日志。",
  FANQIE_PAGE_SCOPE_CHANGED: "番茄页面已发生变化，请在工作标签页核对当前步骤。",
  FANQIE_CATALOG_STATUS_UNVERIFIED: "本批作品的官网状态待核对，请核对投稿或签约状态。",
  FANQIE_INTERRUPTED: "上次上传已中断。",
  FANQIE_DOWNLOAD_CLEANUP_PENDING: "已确认上传，下载文件将在后台重试回收。",
  FANQIE_DOWNLOAD_CLEANUP_FAILED: "有下载文件未能移入回收站，请查看执行日志。",
  FANQIE_DOWNLOAD_CLEANUP_RECOVERED: "下载文件已补回收。",
  FANQIE_DIRECTORY_CONTRACT_GENERATION_PENDING: "等待番茄生成待签合同。",
  FANQIE_DIRECTORY_CONTRACT_PENDING: "等待在番茄完成签署。",
  FANQIE_AUTHORIZATION_SYNC_PROMPT: "官网弹出了番茄畅听同步确认，请在番茄核对同步设置。",
  FANQIE_CONTRACT_PREVIEW_UNVERIFIED: "未能核对番茄的合同预览或确认按钮，请查看执行日志。",
  FANQIE_CONTRACT_GENERATION_FAILED: "官网已回到合同预览，请查看番茄页面提示或执行日志。",
  FANQIE_CONTRACT_GENERATION_TIMEOUT: "15 分钟内未核对到签约验证页。请在番茄「成品发行 → 待授权」核对本批作品。",
  FANQIE_CONTRACT_VERIFICATION_READ_FAILED: "签约页读取失败，已暂停跟踪。请核对原合同的签署状态和回执。",
  FANQIE_CONTRACT_VERIFICATION_REQUIRED: "新开的签约页缺少「数据安全验证」，请核对当前签约页面。",
  FANQIE_CONTRACT_VERIFICATION_AMBIGUOUS: "当前批次打开了多个验证页，请在番茄核对签约窗口。",
  FANQIE_CONTRACT_CODE_INVALID: "请输入正确的6位验证码。签约已暂停，请在官网完成验证后核对回执。",
  FANQIE_CONTRACT_CODE_EXPIRED: "验证码已过期。签约已暂停，请在官网重新验证后核对回执。",
  FANQIE_CONTRACT_CODE_NO_COUNTDOWN: "获取验证码后未开始倒计时，签约已暂停。请查看签约页顶部提示。",
  FANQIE_CONTRACT_CODE_SEND_FAILED: "验证码发送失败。签约已暂停，请查看签约页顶部提示后继续。",
  FANQIE_CONTRACT_SMS_TIMEOUT: "约 60 秒内未从远控短信同步到新的验证码，签约已暂停；请确认手机短信同步正常后重新扫描。",
  FANQIE_CONTRACT_CODE_RETRY_EXHAUSTED: "验证码连续 3 次未通过，签约已暂停；请核对官网提示与远控短信后重新发起。",
  FANQIE_CONTRACT_SIGN_CONTROL_TIMEOUT: "签约页加载或手写签名/签署控件等待超时，签约已暂停；请核对当前签约窗口。",
  FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING: "未找到可直接使用的「最近手写签名」卡片，签约已暂停；请在电子牵页面确认已保存签名后重新扫描。",
  FANQIE_CONTRACT_RECEIPT_TIMEOUT: "签署后未在限定时间内出现「牵起理想合作」完成提示，请核对官网合同状态。",
  FANQIE_CONTRACT_LINK_NOT_READY: "官网签约链接尚未生成。独立补签队列会自动跳过；上传签约流程已暂停，请稍后在番茄页面查看签约状态。",
  FANQIE_CONTRACT_PREVIEW_LEFT: "已离开合同预览。请到番茄「成品发行 → 待授权」找到本批作品继续签约。",
  FANQIE_CONTRACT_LIST_AMBIGUOUS: "待签约列表中有重复编号或无法辨认的合同。请核对官网列表后重新扫描。",
  FANQIE_CONTRACT_LIST_CHANGED: "这份合同已不在当前页的待签约列表中。请核对官网状态后重新扫描。",
  FANQIE_CONTRACT_ROW_UNVERIFIED: "无法在官网唯一定位这份待签约合同。请核对编号后重新扫描。",
  FANQIE_CONTRACT_ACTION_UNVERIFIED: "该行的签约入口缺失或不唯一。请核对官网后重新扫描。",
  FANQIE_EXISTING_CONTRACT_UNVERIFIED: "无法核对本批作品对应的合同，请查看执行日志。",
  FANQIE_EXISTING_CONTRACT_UNAVAILABLE: "官网暂未提供本批合同的签约入口，请查看番茄的授权合同页面。",
  FANQIE_DIAGNOSTICS_OPEN_FAILED: "无法打开执行日志目录。",
  FANQIE_TRACE_WRITE_FAILED: "无法保存执行日志，批次已暂停。",
  FANQIE_SONG_COUNT_UNVERIFIED: "官网表单的歌曲数量与本批不一致，请查看报错截图。",
  FANQIE_SONG_CARD_UNVERIFIED: "无法定位当前歌曲卡片，请查看报错截图。",
  FANQIE_CHOICE_CONTROL_UNVERIFIED: "官网的音乐类型、歌曲属性或 AI 选项需要核对。",
  FANQIE_UPLOAD_CONTROL_UNVERIFIED: "找不到当前歌曲的文件上传入口，请查看报错截图。",
  FANQIE_FILE_CHOOSER_TIMEOUT: "点击上传入口后未打开文件选择器，请查看报错截图。",
  FANQIE_FILE_CHOOSER_SCOPE_CHANGED: "文件选择器与当前歌曲或上传字段不匹配，请查看报错截图。",
  FANQIE_FILE_TRANSFER_FAILED: "浏览器未能载入本地文件，请查看该歌曲的执行日志。",
  FANQIE_UPLOAD_READBACK_REQUIRED: "上传失败或回执与选中的文件不符，请查看报错截图。",
  FANQIE_UPLOAD_READBACK_TIMEOUT: "等待上传确认超时，请查看该歌曲的执行日志。",
  FANQIE_UPLOAD_RETRIES_EXHAUSTED: "歌曲或歌词上传失败，自动重试 3 次仍未成功；该歌曲已暂停，请检查文件和番茄页面。",
  FANQIE_UPLOAD_RETRY_CONTROL_UNVERIFIED: "上传失败后未能核对唯一的重试按钮，已暂停该歌曲，请查看番茄页面和执行日志。",
  FANQIE_COVER_UPLOAD_FAILED: "官网报告封面上传失败，请查看报错截图。",
  FANQIE_COVER_UPLOAD_RETRIES_EXHAUSTED: "封面裁剪或上传超时/失败，自动关闭裁剪框并重传 3 次仍未成功；该歌曲已暂停，请查看执行日志和番茄页面。",
  FANQIE_COVER_RETRY_CONTROL_UNVERIFIED: "封面上传失败后未能核对“重新上传”按钮，已暂停该歌曲，请查看执行日志和截图。",
  FANQIE_COVER_CROP_CLOSE_UNVERIFIED: "封面裁剪等待超时，但未能核对裁剪框的关闭按钮；已暂停该歌曲，请检查页面和执行日志。",
  FANQIE_COVER_READBACK_REQUIRED: "未能核对歌曲封面预览，请查看执行日志中的歌名、歌曲序号和截图。",
  FANQIE_COPYRIGHT_PROOF_CONTROL_UNVERIFIED: "官网未显示可核对的版权证明上传控件。",
  FANQIE_COPYRIGHT_PROOF_READBACK_REQUIRED: "官网未返回版权证明的上传确认。",
  FANQIE_UPLOAD_CONFIRMATION_UNVERIFIED: "未找到官网确认上传按钮，请核对上传表单。",
  FANQIE_DIRECTORY_FIELD_VALIDATION: "番茄歌曲表单校验失败，请在执行日志中查看歌曲序号、字段和截图。",
  FANQIE_LYRICS_CONTENT_REJECTED: "番茄提示这首歌的歌词内容不符合规范；执行日志已记录歌名和序号。请用修订后的真实歌词替换歌词附件，再重新核对。",
  FANQIE_LYRICS_CONTENT_REJECTED_UNMAPPED: "番茄提示歌词内容不符合规范，但未能唯一匹配歌曲；已暂停上传，请查看执行日志和页面提示。",
  FANQIE_SUBMISSION_REJECTION_UNMAPPED: "番茄提示作品信息提交失败，但歌名无法唯一匹配到本批歌曲；已暂停并保留页面，请查看执行日志。",
  FANQIE_SUBMISSION_REJECTION_RETRIES_EXHAUSTED: "番茄连续拒绝了多首作品，自动剔除和复核已达到 7 次上限；已暂停并保留页面，请人工检查剩余歌曲。",
  FANQIE_ALL_SONGS_REJECTED: "本批歌曲都被番茄拒绝，未进入签约或归档；已回收拒绝歌曲的本地音频、歌词和封面。",
  [fanqieRecycledRejectionIssue]: "番茄拒绝了这首作品；对应的本地音频、歌词和封面已移入系统回收站。",
  FANQIE_REJECTED_MATERIALS_CLEANUP_FAILED: "番茄已拒绝这首作品，但本地素材未能全部安全移入回收站；批次已暂停，请查看执行日志后处理。",
  FANQIE_DIRECTORY_REPAIR_LIMIT: "这首歌重试后仍有字段报错，请查看执行日志中的歌曲序号和截图。",
  FANQIE_DIRECTORY_DELETE_UNVERIFIED: "未能核对出错歌曲卡片的删除入口，请查看截图。",
  FANQIE_UPLOAD_PAGE_ERROR: "番茄上传页面报错，请在执行日志中查看截图。",
  FANQIE_AUTHORIZATION_STEP_UNVERIFIED: "确认上传后，官网未进入可核对的签约步骤。",
  FANQIE_ARCHIVE_MARKER_UNVERIFIED: "官网归档标记未出现；本首歌曲尚未归档，可在核对后重试。",
  FANQIE_SAVED_WORK_READBACK_REQUIRED: "官网回执未读全，请先核对本批作品和上传窗口。",
};

export type FanqieDownloadSong = {
  id: string;
  folder: string;
  audioName: string;
  title: string;
  singer: string;
  release?: FanqieDirectoryRelease;
  issue?: string;
  needsCover?: true;
};

export type FanqieDownloadBatchItem = FanqieDownloadSong & {
  state: "queued" | "uploading" | "uploaded" | "skipped" | "needs_review" | "failed";
  pendingJobId?: string;
  pendingSubmissionIssue?: "FANQIE_SUBMISSION_REJECTION_UNMAPPED";
  archiveObserved?: true;
  workId?: string;
  officialStatus?: string;
  round?: number;
};

export function isFanqieRecycledRejection(item: FanqieDownloadBatchItem) {
  return item.state === "failed" && item.issue === fanqieRecycledRejectionIssue;
}

export function isFanqieDownloadItemSettled(item: FanqieDownloadBatchItem) {
  return item.state === "uploaded" || item.state === "skipped" || isFanqieRecycledRejection(item);
}

// In-memory snapshot of the remote SMS sync table. Codes travel only over IPC and
// are never written to queue status, journals, traces or diagnostics.
export type ContractSmsCode = {code:string;receivedAt:number};
export type ContractSmsSnapshot = {hasSms:boolean;codes:ContractSmsCode[];observedAt:number};

export type ContractSignPhase = "first_code" | "sign_document" | "second_code" | "receipt";

export type ContractQueueStatus = {
  id: string;
  entries: {number:string;state:"pending"|"skipped"|"confirmed"}[];
  stage?: FanqieSignatureStage;
  signPhase?: ContractSignPhase;
  signAttempt?: number;
  smsWaiting?: boolean;
  issue?: string;
};

export type FanqieSignatureStage = "manual_confirmation" | "generating" | "open_signing_page" | "open_existing_contract" | "verify_generated_contract" | "complete_signing"
  | "review_document" | "confirm_signature" | "checking_receipt";

export type FanqieDownloadBatch = {
  id: string;
  state: "uploading" | "awaiting_signature" | "complete" | "needs_review";
  items: FanqieDownloadBatchItem[];
  issue?: string;
  preferences?: FanqieDirectoryPreferences;
  round?: number;
  remaining?: number;
  hasDiagnostics?: boolean;
  cleanupPending?: true;
  signatureStage?: FanqieSignatureStage;
  signingWindowRequired?: boolean;
  prepareContracts?: true;
};

export type FanqieDownloadPreview = {
  fingerprint: string;
  configurationRequired: boolean;
  limit: number;
  signContract?: boolean;
  items: FanqieDownloadSong[];
  batch: FanqieDownloadBatch | null;
  rootIssue?: string;
  hasDiagnostics?: boolean;
};

export function isFanqieDownloadActive(batch?: FanqieDownloadBatch | null) {
  return batch?.state === "uploading" || (batch?.state === "awaiting_signature" && !!batch.signatureStage && !batch.issue);
}
