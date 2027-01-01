import {fanqieDownloadIssues} from '../shared/fanqie-downloads';
import {doubaoReasonLabels} from '../shared/doubao-lyrics';
import {tianyinReasonLabels} from '../shared/tianyin-lyrics';
import {miguErrors} from '../shared/migu';
import {qishuiClassicRenameResume,qishuiStudioCreationErrors,qishuiStudioProgressPrefix,qishuiStudioStepLabels} from '../shared/qishui';
import {pulePageErrors} from '../shared/pule-browser';
import {lyricFormatIssues} from '../shared/lyric-writing';

const states:Record<string,string>={running:'执行中',waiting:'等待素材或外部结果',blocked:'已阻塞',stopping:'正在停止后续步骤',stopped:'已停止本次',completed:'本次已完成',failed:'失败',dispatching:'已发送请求',submitted:'已提交',reviewing:'审核中',published:'已上架',rejected:'已驳回',unknown:'结果未知，待对账',succeeded:'阶段完成',waiting_external_dot:'等待 dot 素材',model_pending:'等待模型评估',model_blocked:'评估已阻塞',model_passed:'模型评估达标',model_failed:'未达质量阈值',not_found:'未找到结果'};
const reasons:Record<string,string>={COVER_REQUIRED:'等待专属封面',TEXT_BATCH_DUPLICATE:'本首与同批歌曲重复，改写次数已用完',INSTRUMENTAL_MUSIC_REQUIRED:'纯音乐需要开启谱乐生成',THEME_REQUIRED:'请先填写创作主题',FANQIE_UPLOAD_PENDING:'等待上传番茄',FANQIE_MATERIALS_CHANGED:'作品材料已变化，请核对',RESTART_RECONCILE_REQUIRED:'上传结果待核对',ACTIVE_RUN:'该计划已有未结束的执行',SUMMARY_CONFLICT:'确认摘要已变化，请重新确认',TEXT_GRANT_REQUIRED:'请先配置文本模型价格并授权本次额度',LEGACY_CONFIGURATION_REQUIRED:'旧计划需要在统一中心补全配置',LEGACY_CONFIGURATION_REVIEW_REQUIRED:'请核对并补全迁移计划',COVER_REFRESH_REQUIRED:'歌词已改写，等待与新版本匹配的封面',MANUAL_MUSIC_IMPORT_INTEGRATION_UNAVAILABLE:'计划中的手动音频关联待接入',DOT_EXTERNAL_TRIGGER_UNAVAILABLE:'dot 暂无客户端触发接口，等待已配置渠道交付',MODEL_EVALUATION_CONFIGURATION_REQUIRED:'请配置文本模型和授权额度',TEXT_AUTHORIZATION_REQUIRED:'文本模型额度尚未授权',ALBUM_CATALOG_INTEGRATION_UNAVAILABLE:'真实专辑目录待接入',ALBUM_CREATE_INTEGRATION_UNAVAILABLE:'新建专辑待接入',ALBUM_APPEND_INTEGRATION_UNVERIFIED:'追加专辑能力未验证',LIVE_MODEL_CATALOG_REQUIRED:'供应商实时可用模型尚未核实',SUNO_OFFICIAL_API_UNVERIFIED:'Suno 官方生成接口未核实',PULE_URL_REQUIRED:'等待谱乐 AI 的准确网址',PUBLICATION_EXECUTOR_UNAVAILABLE:'平台提交能力待接入',VIDEO_PUBLISH_INTEGRATION_UNAVAILABLE:'抖音视频发布待接入',PLAN_RUN_ACTIVE:'该计划已有未结束的执行',REVISION_CONFLICT:'计划已修改，请刷新后重新确认',PLAN_CONFIRMATION_STALE:'配置已变化，请重新确认',MATERIALS_REQUIRED:'等待完整发布材料'};
Object.assign(reasons,{ROUTE_DEFAULT_CHANGED:'默认配置已变化，请编辑计划并重新核对授权',ROUTE_PROFILE_CHANGED:'配置版本已变化，请重新核对',TEXT_ROUTE_REQUIRED:'请选择默认歌词与提示词配置',IMAGE_ROUTE_REQUIRED:'请选择封面图片方式',MUSIC_ROUTE_REQUIRED:'请选择音乐生成配置',IMAGE_ADAPTER_UNAVAILABLE:'图片 API 待接入，请选择外部导入',EXISTING_AUDIO_ROUTE_REQUIRED:'此计划使用生成路线，绑定已有作品请新建“绑定已有音频”计划',EXISTING_AUDIO_BINDING_REQUIRED:'请选择并绑定已有作品音频',MANAGED_MUSIC_WORK_SCOPE:'作品归属或内容已变化，请核对原作品',LYRICS_MISMATCH:'作品歌词与本项最终稿不一致',TITLE_MISMATCH:'作品标题与本项最终稿不一致',ARTIST_MISMATCH:'作品作者不一致',MATERIALS_LOCKED:'材料已进入发布队列，当前版本已锁定',RIGHTS_ATTESTATION_REQUIRED:'请确认本版材料和授权依据',MUSIC_GRANT_REQUIRED:'请选择音乐账号、模型、预算并明确授权',MUSIC_OUTCOME_UNKNOWN:'原生成任务结果未知，等待核对',STOPPED_BEFORE_MUSIC_DISPATCH:'已在音乐请求派发前停止'});
Object.assign(reasons,{
 ...lyricFormatIssues,
 LYRIC_FORMAT_RETRYING:'正在补齐作词回包',
 HTTP_ADDRESS_REJECTED:'服务域名未解析出可用的公网地址',
 HTTP_DNS_FAILED:'服务域名解析失败',
 HTTP_TLS_FAILED:'服务的 HTTPS 校验失败',
 HTTP_CONNECT_TIMEOUT:'服务连接超时，请检查网络',
 HTTP_TIMEOUT:'服务请求超时，待核对结果',
 IMAGE_DOWNLOAD_FAILED:'封面已生成，图片下载失败',
 IMAGE_OUTCOME_UNKNOWN:'封面生成结果待核对',
 COVER_IMAGE_RETRY_REQUIRED:'请在专属封面区域重试',
 COVER_IMAGE_OUTCOME_UNCONFIRMED:'请核对原出图结果并导入封面',
});
Object.assign(reasons,{
 LYRIC_REVIEW_INVALID:'旧作词记录的评分格式未通过校验；请重新评分并核对结果',
 LYRIC_REVIEW_RETRY_EXHAUSTED:'评分结果格式不符合要求，系统已自动重评 2 次；未采用无效评分，可重新评分',
 LYRIC_REVIEW_RETRY_BUDGET_INSUFFICIENT:'剩余预算不足以完成自动重评；请在新执行中重新核对并授权额度',
 LYRIC_REVIEW_SCOPE_MISMATCH:'评分对应的歌词版本不匹配，已停止操作；请核对执行日志',
 LYRIC_TITLE_DUPLICATE_EXHAUSTED:'未取得同一提示词引擎下的两个不同歌名，已保留创作结果',
 LYRIC_TITLE_RETRY_BUDGET_INSUFFICIENT:'剩余额度不足以继续取名，已保留创作结果',
 LYRIC_TITLE_REPAIR_REQUIRED:'待补歌名，草稿已保存',
 LYRIC_TITLE_REPAIRING:'正在重新取名',
 LYRIC_TITLE_REPAIRED:'歌名已补齐',
 LYRIC_CREATING_DRAFT:'正在生成风格和创作内容',
 DOUBAO_LYRIC_REVIEW:'正在诊断歌词并评分',
 DOUBAO_LYRIC_REWRITE:'正在优化歌词',
 LYRIC_OPTIMIZING_AND_SCORING:'正在优化歌词并评分',
 LYRIC_GENERATING_TITLES:'正在生成两个歌名',
 LYRIC_BLUEPRINT_DUPLICATE:'借鉴曲目与近期记录重复',
 LYRIC_BLUEPRINT_SAME_RESPONSE:'本轮选择的借鉴曲目彼此重复',
 LYRIC_BLUEPRINT_INVALID:'模型返回的风格、歌词或借鉴曲目信息不完整',
 LYRIC_REVIEW_RESPONSE_INVALID:'模型返回的歌词分析、优化稿或评分不完整',
 LYRIC_STYLE_OR_THEME_MISMATCH:'优化稿与本次风格或主题不符，请核对引擎与蓝本',
 LYRIC_DRAFT_REQUIRED:'本次作词缺少可用的创作结果',
 LYRIC_PIPELINE_RESTART_REQUIRED:'此作词步骤需要重新执行',
});
Object.assign(reasons,{
 SUNO_CN_CONTENT_REJECTED:'苏诺提示内容涉及敏感主题，正在重新生成歌词与曲风并重试一次',
 SUNO_CN_CONTROL_UNAVAILABLE:'苏诺创作表单控件未能完成操作，请查看对应执行日志',
 SUNO_CN_EXISTING_GENERATION:'该苏诺之音账号还有歌曲在生成。本次未提交，请等已有歌曲完成后重试',
 SUNO_CN_FORM_VALUE_CHANGED:'苏诺创作表单没有保留填写内容，请核对执行日志',
 SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING:'原执行缺少作品标识。可从苏诺作品列表下载原 WAV，回到本轮补录。',
 SUNO_CN_WAV_IMPORT_SCOPE:'本轮已无法补录，请刷新执行详情核对状态。',
 SUNO_CN_WAV_IMPORT_BUSY:'本计划正在处理其他轮次，稍后可补录原 WAV。',
 SUNO_CN_WAV_IMPORT_FORMAT:'请选择从苏诺下载的原 WAV 文件。',
 SUNO_CN_WAV_IMPORT_DUPLICATE:'A、B 两版选择了相同的音频，请分别选择。',
 SUNO_CN_WAV_IMPORT_FAILED:'补录原 WAV 失败，请核对所选文件后重试。',
 SUNO_CN_WAV_RECOVERY_PAIR_CONFLICT:'苏诺之音 A、B 版匹配到同一首官网作品，请核对两版原曲后再下载',
 SUNO_CN_WAV_RECOVERY_ASSET_MISSING:'已确认原作品，但 WAV 尚未归档；请重试下载阶段',
 SUNO_CN_WAV_RECOVERY_ROW_NOT_VISIBLE_A:'已匹配 A 版原作品，但页面未能显示该作品行；请刷新作品列表后重试下载',
 SUNO_CN_WAV_RECOVERY_ROW_NOT_VISIBLE_B:'已匹配 B 版原作品，但页面未能显示该作品行；请刷新作品列表后重试下载',
 SUNO_CN_WAV_RECOVERY_ROW_DISAPPEARED_A:'A 版作品行在核对过程中消失，WAV 未下载；请刷新列表后重试',
 SUNO_CN_WAV_RECOVERY_ROW_DISAPPEARED_B:'B 版作品行在核对过程中消失，WAV 未下载；请刷新列表后重试',
 SUNO_CN_WAV_RECOVERY_ROW_CHANGED_A:'A 版作品信息在核对过程中变化，WAV 未下载；请检查执行日志后重试',
 SUNO_CN_WAV_RECOVERY_ROW_CHANGED_B:'B 版作品信息在核对过程中变化，WAV 未下载；请检查执行日志后重试',
});
const musicAssetProgress:Record<string,string>={
 ORIGINAL_ASSETS_PENDING:'正在获取原曲',
 MUSIC_ASSETS_CHECKING:'正在核对原曲',
 MUSIC_ORIGINAL_PENDING:'等待平台返回原曲',
 MUSIC_ORIGINAL_QUERY_RETRY:'查询原曲失败，正在重试',
 MUSIC_ORIGINAL_QUERY_FAILED:'无法查询原曲，请核对后重试',
 MUSIC_ORIGINAL_WAIT_EXPIRED:'等待原曲超时，请核对后重试',
 MUSIC_ASSETS_PREPARING_A:'正在准备 A 版下载',
 MUSIC_ASSETS_PREPARING_B:'正在准备 B 版下载',
 MUSIC_ASSETS_DOWNLOADING_A:'正在下载 A 版',
 MUSIC_ASSETS_DOWNLOADING_B:'正在下载 B 版',
 MUSIC_ASSETS_ARCHIVING:'正在归档原曲',
};
export const musicAssetProgressLabel=(reason?:string)=>reason?musicAssetProgress[reason]:undefined;
const sunoControlStages:Record<string,string>={
 MODEL_WAIT:'等待创作区加载',LAYOUT:'展开创作区',PROMO:'处理活动弹窗',SESSION:'检查登录状态',
 MODEL_SELECT:'选择苏诺模型',TEXT_MODE:'切换文生音乐模式',INSPIRATION:'填写文生灵感',
 INSTRUMENTAL_SWITCH:'设置纯音乐选项',CUSTOM_MODE:'切换自定义模式',CUSTOM_PARAMETERS:'填写自定义参数',
 CUSTOM_VOICE:'设置歌词和人声',CUSTOM_TIMBRE:'设置自定义音色',VALUE_READBACK:'核对创作参数',
};
const sunoControlClasses:Record<string,string>={TIMEOUT:'等待超时',TYPE_ERROR:'控件操作异常',ABORT:'操作中止',ERROR:'页面操作异常',OTHER:'未知错误'};
export function sunoControlFailureMessage(code?:string) {
 if(!code)return;
 const instrumentalFailures:Record<string,string>={
  SUNO_CN_INSTRUMENTAL_SWITCH_NOT_FOUND:'页面加载后仍未找到纯音乐开关',
  SUNO_CN_INSTRUMENTAL_SWITCH_AMBIGUOUS:'页面出现多个可能的纯音乐开关，已停止避免误点',
  SUNO_CN_INSTRUMENTAL_SWITCH_NOT_INTERACTIVE:'找到纯音乐开关，但当前不可点击',
  SUNO_CN_INSTRUMENTAL_SWITCH_CLICK_TIMEOUT:'点击纯音乐开关等待超时',
  SUNO_CN_INSTRUMENTAL_SWITCH_STATE_TIMEOUT:'点击后页面未确认纯音乐状态已更新',
  SUNO_CN_INSTRUMENTAL_SWITCH_STATE_UNAVAILABLE:'页面未提供可核对的纯音乐开关状态',
 };
 if(instrumentalFailures[code])return `苏诺之音${instrumentalFailures[code]}，此次尚未提交生成请求`;
 const mismatch=/^SUNO_CN_CONTROL_(INSPIRATION|INSTRUMENTAL|CUSTOM_PARAMETERS)_READBACK_MISMATCH$/u.exec(code);
 if(mismatch){
  const labels:Record<string,string>={INSPIRATION:'文生灵感',INSTRUMENTAL:'纯音乐选项',CUSTOM_PARAMETERS:'自定义创作参数'};
  return `苏诺之音${labels[mismatch[1]]}未通过页面读回核对`;
 }
 const match=/^SUNO_CN_CONTROL_([A-Z_]+)_(TIMEOUT|TYPE_ERROR|ABORT|ERROR|OTHER)$/u.exec(code);
 if(!match||!sunoControlStages[match[1]])return;
 return `苏诺之音${sunoControlStages[match[1]]}失败（${sunoControlClasses[match[2]]}），此次尚未提交生成请求`;
}
const musicBrowserConnectionMessages:Record<string,string>={
 DNS:'域名解析失败，请检查 DNS 或代理设置',
 PROXY:'未能通过当前代理连接，请检查代理状态',
 CERTIFICATE:'官网 HTTPS 校验失败，请检查系统时间和浏览器证书',
};
export function musicBrowserConnectionMessage(code?:string) {
 const match=/^(PULE|SUNO_CN)_BROWSER_(DNS|PROXY|CERTIFICATE)_FAILED$/u.exec(code??'');
 if(match)return `${match[1]==='PULE'?'谱乐 AI':'苏诺之音'}${musicBrowserConnectionMessages[match[2]]}`;
}
function sunoWavRecoveryMessage(code?:string) {
 if(!code)return;
 const match=/^SUNO_CN_WAV_RECOVERY_MATCH_COUNT_([AB])_(\d+|99_PLUS)$/u.exec(code);
 if(!match)return;
 const version=match[1],count=match[2]==='99_PLUS'?'99+':Number(match[2]);
 if(count===0)return `苏诺之音${version} 版作品列表等待加载后仍未匹配到原作品（匹配 0 行），WAV 未下载；请检查账号和执行日志`;
 if(count===1)return `苏诺之音${version} 版作品列表未稳定（候选 1 行），WAV 未下载；请刷新列表后重试`;
 return `苏诺之音${version} 版有 ${count} 行符合原作品标识，无法安全选择，WAV 未下载；请核对重复作品`;
}
const sunoWavFailures:Record<string,string>={
 PROVIDER_TIMEOUT:'官网获取原 WAV 超时',
 PREPARATION_STALLED:'原 WAV 准备窗口长时间未更新',
 NOT_STARTED:'浏览器下载未开始',
 TRANSFER_INCOMPLETE:'原 WAV 文件传输未完成',
 VALIDATION_FAILED:'原 WAV 文件不完整或格式异常',
 CONVERSION_RETRIES_EXHAUSTED:'官网未能创建 WAV 转换任务',
 DOWNLOAD_HANDOFF_MISSING:'下载弹窗已关闭，浏览器未收到文件',
 MULTIPLE_DIALOGS:'出现多个 WAV 下载弹窗，请核对原作品',
};
export function sunoWavFailureMessage(code?:string,titleA?:string,titleB?:string){
 if(code==='SUNO_CN_WAV_PROVIDER_TIMEOUT_AB'){
  const titles=[titleA,titleB].filter((title):title is string=>!!title).map(title=>`《${title}》`).join('、');
  return `苏诺之音 A、B 两版${titles} · 官网获取原 WAV 均超时`;
 }
 const match=/^SUNO_CN_WAV_([A-Z_]+)_([AB])$/u.exec(code??'');
 if(!match||!sunoWavFailures[match[1]])return;
 const version=match[2];
 const title=version==='A'?titleA:titleB;
 return `苏诺之音 ${version} 版${title?`《${title}》`:''} · ${sunoWavFailures[match[1]]}`;
}
reasons.WORKFLOW_FANQIE_DOWNLOAD_SINGER_REQUIRED = '所选番茄发布账号缺少对应歌手，请在账号管理关联歌手后重试';
export const qishuiStudioProgressLabel=(reason?:string)=>{
 if(!reason?.startsWith(qishuiStudioProgressPrefix))return;
 const step=reason.slice(qishuiStudioProgressPrefix.length);
 return Object.hasOwn(qishuiStudioStepLabels,step)?qishuiStudioStepLabels[step]:undefined;
};
export const planExecutionMessage=(s?:string)=>s?(qishuiStudioProgressLabel(s)??musicAssetProgressLabel(s)??musicBrowserConnectionMessage(s)??sunoControlFailureMessage(s)??sunoWavFailureMessage(s)??sunoWavRecoveryMessage(s)??reasons[s]??fanqieDownloadIssues[s]??miguErrors[s]??states[s]??s):'';
export const planStageLabels:Record<string,string>={dot:'获取素材',text_generate:'生成文本',text_score:'文本评分',lyric_write:'AI作词',music_submit:'提交音乐生成',music_assets:'下载歌曲',cover:'封面图片',materials:'归档作品'};

const beforeDispatch = new Set([
 'TEXT_DISPATCH_BLOCKED', 'TEXT_REQUEST_PREPARATION_FAILED', 'TEXT_CREDENTIAL_SCOPE', 'TEXT_CREDENTIAL_FORMAT',
 'STOPPED_BEFORE_MUSIC_DISPATCH',
 'TEXT_TLS_FAILED_BEFORE_DISPATCH', 'TEXT_CONNECT_TIMEOUT_BEFORE_DISPATCH', 'TEXT_CONNECT_FAILED_BEFORE_DISPATCH',
]);
const uncertainOutcome = new Set([
 'TEXT_OUTCOME_UNKNOWN', 'TEXT_PROCESS_INTERRUPTED', 'MUSIC_OUTCOME_UNKNOWN',
 'WORKFLOW_SUNO_CN_BROWSER_RECEIPT_UNKNOWN', 'WORKFLOW_PULE_BROWSER_RECEIPT_UNKNOWN',
 'RESTART_RECONCILE_REQUIRED',
]);
export const textProviderCreditsRequired = 'TEXT_PROVIDER_CREDITS_REQUIRED';
export const unsentTextReasons:Partial<Record<string,string>>={
 TEXT_DNS_TEMPORARY_FAILURE:'文本服务 DNS 暂时不可用，已安全重试一次仍未发出请求',
 TEXT_DNS_LOOKUP_FAILED:'无法解析文本服务地址，本次请求未发送',
 TEXT_DNS_ADDRESS_REJECTED:'文本服务地址解析结果不安全，已拦截请求',
 TEXT_TLS_FAILED_BEFORE_DISPATCH:'文本服务 HTTPS 校验失败，本次请求未发送',
 TEXT_CONNECT_TIMEOUT_BEFORE_DISPATCH:'连接文本服务超时，本次请求未发送',
 TEXT_CONNECT_FAILED_BEFORE_DISPATCH:'无法连接文本服务，本次请求未发送',
 TEXT_ENDPOINT_REJECTED:'文本服务地址未通过安全校验，本次请求未发送',
 TEXT_WORKSPACE_CHANGED_BEFORE_DISPATCH:'工作区切换中止了请求，本次未发送',
 TEXT_NETWORK_DISABLED:'当前运行模式禁用了网络请求',
 TEXT_SECURE_STORAGE_UNAVAILABLE:'本机安全存储不可用，未读取 API 凭据',
 TEXT_CREDENTIAL_STORAGE_READ_FAILED:'无法读取已保存的文本 API 凭据',
 TEXT_CREDENTIAL_STORAGE_DECRYPT_FAILED:'无法解密已保存的文本 API 凭据',
 TEXT_CREDENTIAL_STORAGE_INVALID:'已保存的文本 API 凭据格式无效',
};
const confirmedUnsent = (state: string, reason?: string) =>
 state === 'confirmed_unsent' || (!!reason && beforeDispatch.has(reason));
export function needsOutcomeCheck(state: string, reason?: string) {
 if (reason === textProviderCreditsRequired || confirmedUnsent(state, reason)) return false;
 return state === 'unknown' || state === 'not_found' || !!reason && uncertainOutcome.has(reason);
}
export const qishuiReceiptPending = (reason?: string) =>
 reason === "QISHUI_RELEASE_RECEIPT_UNKNOWN" || reason === "QISHUI_RELEASE_REVIEW_LOGIN_REQUIRED" ||
 reason === "QISHUI_RELEASE_REVIEW_PAGE_ERROR";

export const resumeOriginalPairLabel = "从原候选继续导出";
const originalPairStatuses: Record<string,string> = {
 QISHUI_EXPORT_RENAME_UNVERIFIED:"已生成 · 音轨名待核对",
 QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED:"原候选待核对",
 [qishuiClassicRenameResume]:"正在核对原候选并继续导出",
 QISHUI_CLASSIC_RENAME_CLAIMED:"正在核对原候选",
};
export const qishuiOriginalPairStatus = (reason?: string) =>
 !!reason && Object.hasOwn(originalPairStatuses,reason);

export function planStageStatus(state: string, reason?: string, stage?: string) {
 if (reason && qishuiOriginalPairStatus(reason)) return originalPairStatuses[reason];
 if (qishuiReceiptPending(reason)) return "已点击发布 · 审核回执待核对";
 if (reason === "QISHUI_EXPORT_RECEIPT_UNKNOWN") return "导出期间执行中断，请先核对官网导出结果，避免重复提交";
 if (reason === "QISHUI_AI_EXPORT_REVIEW_REQUIRED" || reason === "QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE") return "已生成，导出待核对";
 if (reason === "QISHUI_AI_EXPORT_RESUME") return "正在接续原任务导出";
 const qishuiProgress=state==='waiting'&&qishuiStudioProgressLabel(reason);
 if(qishuiProgress)return qishuiProgress;
 if (state === 'waiting' && (reason === 'QISHUI_GENERATION_WAITING_EXISTING' ||
     reason === 'QISHUI_GENERATION_REFRESHING' || reason === 'QISHUI_GENERATION_RECHECKING' ||
     reason === 'QISHUI_STUDIO_WAITING_ACCOUNT' || reason === 'QISHUI_GENERATION_WAITING_IDENTITY' ||
     reason === 'QISHUI_RELEASE_WAITING_ACCOUNT')) return planExecutionMessage(reason);
 if (reason === 'QISHUI_AI_SEND_DRAFT_RETAINED' || reason === 'QISHUI_AI_SEND_RECEIPT_UNKNOWN') return '创作文案发送待核对';
 if (reason === 'QISHUI_AI_REPLY_ACTION_UNAVAILABLE') return '文案已送达 · 生成确认待处理';
 if (reason === 'QISHUI_AI_REPLY_ACTION_UNCONFIRMED') return '文案已送达 · 生成确认待核对';
 if (reason === 'QISHUI_CANDIDATE_UNAVAILABLE') return '歌曲已生成 · 未打开全曲发行';
 if (reason === 'QISHUI_EDITOR_OPEN_UNCONFIRMED') return '歌曲已生成 · 未确认进入编辑器';
 if (reason === 'QISHUI_EDITOR_PROJECT_LIMIT') return '歌曲已生成 · 官网工程数量过多';
 if (reason === 'QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT') return '已进入编辑器 · 原音轨待核对';
 if (reason === 'QISHUI_EDITOR_SOURCE_EMPTY' || reason === 'QISHUI_EXPORT_EDITOR_TIMEOUT' ||
     reason === 'QISHUI_EXPORT_EDITOR_ENTRY_TIMEOUT' || reason === 'QISHUI_AI_EDITOR_LOAD_TIMEOUT' ||
     reason === 'QISHUI_EDITOR_SWITCH_CONFIRMATION_UNAVAILABLE')
   return '歌曲已生成 · 编辑器待核对';
 if (reason && /^QISHUI_(?:AI_SPLIT_|CLASSIC_SPLIT_|AI_SOURCE_TRACK_|AI_TRACK_CANVAS_)/u.test(reason))
   return '歌曲已生成 · 分轨待核对';
 if (reason === 'QISHUI_EDITOR_ISSUE_MENU_UNAVAILABLE') return '歌曲已导出 · 发行菜单待核对';
 if (reason === 'QISHUI_EXPORT_RETRY_UNCONFIRMED') return '导出重试待核对';
 if (reason?.startsWith('QISHUI_EXPORT_DOWNLOAD_')) return '歌曲已生成 · 导出下载待核对';
 if (reason === 'QISHUI_AI_EXPORT_DIALOG_UNAVAILABLE' || reason === 'QISHUI_AI_EXPORT_FORM_UNAVAILABLE' ||
     reason === 'QISHUI_EXPORT_DIALOG_OPEN_TIMEOUT' || reason === 'QISHUI_EXPORT_DIALOG_AMBIGUOUS' ||
     reason === 'QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE')
   return '歌曲已生成 · 导出设置待核对';
 if (reason === 'QISHUI_RELEASE_PAGE_UNVERIFIED' || reason === 'QISHUI_RELEASE_ENTRY_UNAVAILABLE' ||
     reason === 'QISHUI_RELEASE_PUBLISH_UNAVAILABLE') return '歌曲已生成 · 发行待核对';
 if (reason === textProviderCreditsRequired) return '文本 API 余额或可用额度不足';
 if (reason && unsentTextReasons[reason]) return unsentTextReasons[reason];
 if (confirmedUnsent(state, reason)) return '已确认请求未发送';
 if (reason === 'TEXT_HTTP_TIMEOUT_AFTER_DISPATCH') return '文本 API 请求超时 · 服务商可能已受理，请核对原任务';
 if (reason === 'TEXT_HTTP_CONNECTION_RESET_AFTER_DISPATCH') return '文本 API 连接中断 · 服务商可能已受理，请核对原任务';
 if (reason === 'TEXT_HTTP_RESPONSE_INVALID_AFTER_DISPATCH') return '文本 API 响应不完整 · 服务商可能已受理，请核对原任务';
 if (reason === 'TEXT_HTTP_REQUEST_FAILED_AFTER_DISPATCH') return '文本 API 请求后连接失败 · 服务商可能已受理，请核对原任务';
 if (reason === 'TEXT_PROCESS_INTERRUPTED') return '作词处理期间进程中断 · 请核对原供应商任务';
 if (reason === 'TEXT_USAGE_UNKNOWN') return '用量待核对 · 请确认计费结果';
 if (state === 'not_found') return '暂未查到结果 · 不代表请求未受理';
 if (stage === 'publication' && needsOutcomeCheck(state, reason)) return '投稿回执待核对 · 请核对平台状态';
 if (needsOutcomeCheck(state, reason)) return '请求可能已发送 · 请核对原供应商任务';
 if (state === 'dispatching') return '正在处理请求';
 if (state === 'submitted') return '平台已受理 · 等待结果';
 if (state === 'reviewing') return '平台已受理 · 审核中';
 return planExecutionMessage(state);
}
export const noStageReason = '暂无原因记录';
export const showsStageDiagnostics = (state: string, reason?: string) =>
 needsOutcomeCheck(state, reason) || ['waiting', 'failed', 'submitted', 'reviewing'].includes(state);
Object.assign(states,{ready:'待执行',waiting_workflow:'待上一轮完成'});
Object.assign(reasons, {
 COVER_LOCAL_FALLBACK_USED:'已使用本地备用封面',
 DOWNLOAD_ACCOUNT_REQUIRED:'请在计划中选择发布账号，或在账号管理设置唯一的默认发布账号',
 DOWNLOAD_ARTIST_REQUIRED:'请重新选择艺人',
 DOWNLOAD_ROOT_REQUIRED:'请先在「下载目录」设置下载位置',
 DOWNLOAD_ROOT_INVALID:'请重新选择有效的下载目录',
 DOWNLOAD_ROOT_UNAVAILABLE:'下载目录不可用，请检查磁盘和目录配置',
 DOWNLOAD_ROOT_CHANGED:'下载目录已被替换，请重新选择',
 DOWNLOAD_FOLDER_UNAVAILABLE:'无法写入任务下载目录，请检查权限',
 DOWNLOAD_FOLDER_INVALID:'任务下载目录被同名文件或链接占用',
 DOWNLOAD_WRITE_FAILED:'归档写入失败，请检查下载目录和剩余空间',
 DOWNLOAD_FILE_CONFLICT:'下载目录内存在内容不同的同名文件，请核对后重试归档',
 WORKFLOW_ACCOUNT_CHANGED:'账号资料已变更，请编辑计划并重新确认',
 WORKFLOW_ARTIST_CHANGED:'艺人信息已变更，请编辑计划并重新确认',
 WORKFLOW_TEMPLATE_CHANGED:'提示词模板已变更，请编辑计划并重新确认',
 QISHUI_STYLE_REFERENCE_REQUIRED:'请为妙响发布账号选择关联风格模块的模板',
 QISHUI_STYLE_REFERENCE_TOO_LONG:'灵感和参考资料合计超过 50000 字，请减少引用或缩短文案',
 WORKFLOW_TITLE_SOURCE_REQUIRED:'请选择上游歌词，或为发布账号关联有效的提示词引擎',
 WORKFLOW_TITLE_LYRICS_REQUIRED:'只生成歌名时，下游所需的歌词请从网易天音获取',
 LYRIC_STYLE_PROMPT_TOO_LONG:'风格资料与文案合计超出平台上限，请缩短文案或减少勾选项',
 LYRIC_STYLE_NOT_FOUND:'所选风格缺少配对的风格描述词和歌词分析，请核对风格模块',
 WORKFLOW_TEMPLATE_REQUIRED:'请在账号管理中为该音乐人关联提示词模板',
 WORKFLOW_CONFIRMATION_REQUIRED:'请确认本次生成费用',
 WORKFLOW_NODE_UNAVAILABLE:'流程中有不可执行的节点，请编辑计划',
 ...doubaoReasonLabels,
 ...tianyinReasonLabels,
 WORKFLOW_TEXT_PROVIDER_REQUIRED:'请选择该文本节点对应的模型 API',
 WORKFLOW_MUSIC_PROVIDER_REQUIRED:'请选择该歌曲生成节点对应的模型 API',
 WORKFLOW_PUBLICATION_ACCOUNT_REQUIRED:'请在计划的节点配置中选择发布账号',
 WORKFLOW_PUBLICATION_ACCOUNT_MISMATCH:'发布节点账号需与计划选中的同平台账号一致',
 WORKFLOW_PULE_ACCOUNT_REQUIRED:'请在谱乐 AI 节点选择可用的谱乐账号',
 WORKFLOW_SUNO_CN_ACCOUNT_REQUIRED:'请在苏诺之音节点选择可用账号',
 WORKFLOW_SUNO_CN_INSPIRATION_REQUIRED:'请在苏诺之音节点选择文生音乐的灵感来源',
 WORKFLOW_SUNO_CN_INSPIRATION_INVALID:'文生音乐灵感为空或超过 1000 字，请调整上游字段或改选灵感来源',
 WORKFLOW_MUSIC_INPUTS_REQUIRED:'请在音乐节点选择歌名、风格和歌词的来源',
 WORKFLOW_MUSIC_INPUT_VALUE_INVALID:'上游内容不符合音乐节点要求，请核对字段映射',
 WORKFLOW_IMAGE_SELECTION_REQUIRED:'请在音乐节点选择图像渠道和型号',
 WORKFLOW_IMAGE_SELECTION_INVALID:'音乐节点的图像配置不可用，请重新选择',
 WORKFLOW_COVER_KEY_REQUIRED:'请保存音乐节点所选图像渠道的 API Key',
 WORKFLOW_SUNO_CN_BROWSER_RECEIPT_UNKNOWN:'苏诺之音原提交缺少回执',
 SUNO_CN_LOGIN_REQUIRED:'请在账号管理打开所选苏诺之音账号的专属窗口并登录',
 SUNO_CN_VOCAL_STYLE_CONFLICT:'苏诺之音提交前拦截，主唱和音乐风格的人声冲突',
 SUNO_CN_INSUFFICIENT_CREDITS:'苏诺之音提交前拦截，账号积分不足',
 SUNO_CN_SUBMIT_UNCONFIRMED:'苏诺之音网页未确认提交结果',
 SUNO_CN_LIST_UNAVAILABLE:'苏诺之音的「我的歌曲」列表未加载完成',
 SUNO_CN_RESULT_UNCLEAR:'未能从苏诺之音确认本轮的两首作品',
 SUNO_CN_FIRST_TITLE_UNCHANGED:'苏诺之音榜首同名，无法确认本轮作品',
 SUNO_CN_BROWSER_INTERRUPTED:'苏诺之音网页操作中断',
 WORKFLOW_SUNO_CN_WAV_RECOVERY_REQUIRED:'苏诺之音已生成歌曲，原 WAV 未归档，请核对原歌曲',
 SUNO_CN_WAV_RECOVERY_REQUIRED:'苏诺之音歌曲已生成，但暂时无法唯一确认原作品，WAV 下载未完成，请核对作品列表',
 SUNO_CN_RENAME_MENU_UNAVAILABLE:'苏诺之音歌曲已生成，无法打开改名菜单',
 SUNO_CN_RENAME_UNCONFIRMED:'苏诺之音歌曲已生成，改名未确认',
 SUNO_CN_FREQUENT_OPERATION:'苏诺之音提示操作频繁，请稍后在原执行继续',
 SUNO_RETRY_CONFIRMATION_REQUIRED:'重新生成苏诺之音歌曲需要明确确认',
 SUNO_RETRY_SCOPE:'该执行不符合苏诺之音重新生成条件，请核对原账号记录',
 SUNO_CN_WAV_MENU_UNAVAILABLE:'苏诺之音歌曲已生成，无法打开原 WAV 下载菜单',
 SUNO_CN_WAV_PREPARE_FAILED:'苏诺之音未能准备原 WAV，请核对原歌曲',
 SUNO_CN_WAV_MULTIPLE_DIALOGS_A:'苏诺之音 A 版同时出现多个 WAV 下载弹窗，无法确认原下载窗口，请核对原歌曲',
 SUNO_CN_WAV_MULTIPLE_DIALOGS_B:'苏诺之音 B 版同时出现多个 WAV 下载弹窗，无法确认原下载窗口，请核对原歌曲',
 SUNO_CN_WAV_DOWNLOAD_HANDOFF_MISSING_A:'苏诺之音 A 版下载弹窗已关闭，但未检测到浏览器下载或新的转换提示，请核对原歌曲',
 SUNO_CN_WAV_DOWNLOAD_HANDOFF_MISSING_B:'苏诺之音 B 版下载弹窗已关闭，但未检测到浏览器下载或新的转换提示，请核对原歌曲',
 SUNO_CN_WAV_CONVERSION_RETRIES_EXHAUSTED_A:'苏诺之音 A 版转换提示在下载重试预算用尽后仍存在，请核对原歌曲',
 SUNO_CN_WAV_CONVERSION_RETRIES_EXHAUSTED_B:'苏诺之音 B 版转换提示在下载重试预算用尽后仍存在，请核对原歌曲',
 SUNO_CN_WAV_UNAVAILABLE:'等待苏诺之音准备原 WAV 超时',
 SUNO_CN_WAV_CONFIRM_UNAVAILABLE:'苏诺之音的原 WAV 下载按钮不可用',
 SUNO_CN_DOWNLOAD_NOT_STARTED:'苏诺之音原 WAV 重试后仍未开始下载',
 SUNO_CN_WAV_DIALOG_STILL_OPEN:'苏诺之音 WAV 下载框仍打开，请核对已保存文件',
 WORKFLOW_MUSIC_WINDOW_UNAVAILABLE:'任务浏览器无法启动，请检查 Chrome 或 Edge',
 SUNO_CN_BROWSER_MODE_CONFLICT:'苏诺之音账号的浏览器正在以另一种模式运行，请结束原任务或关闭专属窗口后重试',
 WORKFLOW_MUSIC_WINDOW_CLOSED:'任务浏览器已关闭',
 WORKFLOW_MUSIC_PRIOR_RECEIPT_REQUIRED:'同一账号还有同名歌曲的回执待核对，请核对原任务',
 SUNO_CN_WAV_STAGING_INVALID:'找不到与苏诺之音回执匹配的原始 WAV，请核对下载文件',
 WORKFLOW_PULE_INPUTS_REQUIRED:'请在谱乐 AI 节点确认上游字段',
 WORKFLOW_PULE_INPUT_VALUE_INVALID:'上游结果不符合谱乐字段要求，请核对字段映射',
 WORKFLOW_PULE_BROWSER_RECEIPT_UNKNOWN:'谱乐原提交待核对',
 PULE_BROWSER_HISTORY_CHECKING:'正在核对谱乐歌曲记录',
 PULE_BROWSER_HISTORY_NOT_FOUND:'未找到可确认的谱乐回执，请在对应账号核对',
 PULE_BROWSER_HISTORY_AMBIGUOUS:'谱乐有多组相似歌曲，请在对应账号核对',
 PULE_BROWSER_HISTORY_UNAVAILABLE:'暂时无法读取谱乐歌曲记录，请在对应账号核对',
 PULE_BROWSER_HISTORY_LOGIN_REQUIRED:'请登录对应谱乐账号并核对歌曲记录',
 PULE_BROWSER_HISTORY_BASELINE_MISSING:'这次执行缺少提交前的歌曲记录，请在对应谱乐账号核对',
 PULE_LOGIN_REQUIRED:'谱乐账号需重新登录，本次未提交生成',
 PULE_LOGIN_SNAPSHOT_PAGE_UNAVAILABLE:'谱乐账号页面未打开，请检查对应账号的官网窗口',
 PULE_LOGIN_SNAPSHOT_UNVERIFIED:'谱乐账号登录状态无法确认，本次未提交生成。请检查对应账号的官网窗口',
 PULE_FORM_VALUE_CHANGED:'谱乐创作表单未保留填写内容；本次未提交生成，请核对官网表单后重试',
 PULE_INSTRUMENTAL_VALUE_CHANGED:'谱乐 AI 没有保留本次纯音乐设置；本次未提交生成',
 PULE_TITLE_VALUE_CHANGED:'谱乐 AI 没有保留本次歌名；本次未提交生成',
 PULE_LYRICS_VALUE_CHANGED:'谱乐 AI 没有保留本次歌词；本次未提交生成',
 PULE_STYLE_VALUE_CHANGED:'谱乐 AI 没有保留本次风格描述；本次未提交生成',
 PULE_VOICE_VALUE_CHANGED:'谱乐 AI 没有保留本次人声设置；本次未提交生成',
 ...pulePageErrors,
 PULE_BROWSER_CONTROL_TIMEOUT:'等待谱乐网页响应超时',
 PULE_POPUP_POINTER_TARGET_BLOCKED:'谱乐弹窗的关闭按钮仍不可操作，可重试下载原曲',
 PULE_BROWSER_INTERRUPTED:'谱乐网页操作中断',
 PULE_RESULT_UNCLEAR:'谱乐网页未能确认本次生成的两首歌曲',
 PULE_CONTENT_REJECTED:'谱乐提示内容审核失败，无法生成歌曲',
 PULE_RESULT_BASELINE_UNAVAILABLE:'提交前未能读取谱乐歌曲列表',
 PULE_SAVED_SONGS_UNAVAILABLE:'当前谱乐歌曲列表未找到原回执的歌曲，待核对后重试下载',
 PULE_SAVED_SONG_TITLE_CHANGED:'谱乐原歌曲的名称已经变化，请核对后重试下载',
 PULE_DOWNLOAD_RETRIES_EXHAUSTED:'谱乐下载重试 3 次仍失败，可重试原歌曲下载',
 PULE_DOWNLOAD_NOT_STARTED:'等待谱乐开始下载超时，可重试原歌曲下载',
 PULE_WAV_LINK_TIMEOUT:'等待谱乐返回 WAV 下载地址超时',
 PULE_WAV_LINK_FAILED:'谱乐未能提供 WAV 下载地址，可重试原歌曲下载',
 PULE_WAV_LINK_REJECTED:'谱乐拒绝本次 WAV 下载，请核对账号权限',
 PULE_WAV_IDENTITY_UNCONFIRMED:'无法确认谱乐 WAV 属于原歌曲，请核对官网中的歌名',
 PULE_WAV_TRANSFER_FAILED:'谱乐音频传输失败，可重试原歌曲下载',
 PULE_WAV_DNS_FAILED:'谱乐 WAV 下载域名解析失败，可重试原歌曲下载',
 PULE_WAV_INCOMPLETE:'WAV 下载未完成：文件实际长度小于文件头声明，请核对原歌曲后重试',
 PULE_WAV_INVALID:'下载文件不是完整有效的 WAV，请核对原歌曲后重试',
 PULE_INSUFFICIENT_CREDITS:'谱乐 AI 积分不足，请核对账号余额',
 PULE_WAV_SIZE:'谱乐 WAV 文件过大，无法在浏览器中接收',
 PULE_AUDIO_SIZE:'原始音频大小超出接收范围',
 MUSIC_DOWNLOAD_SIZE_LIMIT:'原始音频超过 250 MB 的下载上限',
 PULE_DOWNLOAD_TIMEOUT:'原始音频下载超时，可重试下载原曲',
 WORKFLOW_FANQIE_ACCOUNT_REQUIRED:'所选番茄账号的发布配置不可用',
 WORKFLOW_FANQIE_ACCOUNT_CONNECTING:'正在读取所选番茄账号的发布配置',
 FANQIE_LOGIN_REQUIRED:'请在账号管理登录所选番茄账号',
 FANQIE_ACCOUNT_ID_UNVERIFIED:'暂时无法读取所选番茄账号的登录信息',
 NETEASE_ALBUM_COVER_RESOLUTION:"请在网易云风格模板中使用至少 1024 × 1024 像素的正方形封面",
 NETEASE_ALBUM_TEMPLATE_REQUIRED:'请在发布节点选择已保存的网易云音乐风格模板',
 NETEASE_ALBUM_CHANGED:'网易云音乐模板或文件已修改，请核对模板并重新保存计划',
 NETEASE_ALBUM_ARCHIVE_CONFLICT:'网易云音乐在官网确认成功后清理本批歌曲，请为其他平台另建发布计划',
 WORKFLOW_PUBLICATION_COVER_REQUIRED:'发布前需要生成或导入封面',
 WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED:'请确认本次按连线准备平台发布',
 WORKFLOW_PUBLICATION_PENDING:'等待本批作品生成与归档，随后准备发布',
 WORKFLOW_QISHUI_CONVERSATION_READY:'汽水发布节点已接收作曲对话地址',
 FANQIE_DOWNLOADS_EMPTY:'下载目录中没有识别到可用音频，本次已停止',
 FANQIE_DOWNLOADS_NONE_READY:'歌曲已扫描，但没有通过材料检查和官网重复投稿核对的歌曲；请查看逐首阻断原因',
 FANQIE_DOWNLOAD_ACCOUNT_REQUIRED:'请先选择番茄音乐发布账号',
 FANQIE_DOWNLOAD_ACCOUNT_AMBIGUOUS:'多个番茄账号的目录前缀重复，请先区分账号名称',
 FANQIE_DOWNLOAD_ACCOUNT_FOLDER_NOT_FOUND:'下载根目录未找到当前番茄账号文件夹，请检查下载目录和账号名称',
 FANQIE_DOWNLOAD_ARTIST_FOLDER_NOT_RECOGNIZED:'找到账号文件夹，但没有匹配到配置的歌手文件夹',
 FANQIE_DOWNLOAD_AUDIO_NOT_FOUND:'找到账号和歌手文件夹，但其中没有可识别的音频文件',
 FANQIE_DOWNLOAD_SCAN_FAILED:'下载目录扫描没有完成，请查看扫描日志',
 FANQIE_DIRECTORY_CONTRACT_PENDING:'番茄合同待核对或签署',
 FANQIE_DIRECTORY_RECONCILING:'正在核对番茄回执',
 FANQIE_DIRECTORY_RUN_FAILED:'番茄目录上传失败',
 FANQIE_JOB_NOT_FOUND:'找不到本次番茄上传记录，请核对执行日志',
 WORKFLOW_PUBLICATION_PREPARE_FAILED:'发布材料准备失败，请核对本次作品',
 WORKFLOW_PUBLICATION_MATERIALS_CHANGED:'录音或封面已变更，请核对发布材料',
 WORKFLOW_PUBLICATION_SUBMITTED:'平台已接收本次投稿',
 WORKFLOW_QISHUI_USER_REQUIRED:'汽水音乐待处理。请打开下方对应作品的发布步骤',
 WORKFLOW_QISHUI_USER_RECORDED:'汽水音乐提交已由用户记录',
 ...originalPairStatuses,
 ...qishuiStudioCreationErrors,
 QISHUI_STUDIO_AUTHORIZATION_REQUIRED:'汽水音乐等待核对本首授权协议',
 QISHUI_PLAN_AUTO_AUTHORIZATION_REQUIRED:'此执行曾被旧版自动授权设置拦截',
 QISHUI_RELEASE_SETTINGS_UNAVAILABLE:'发布设置未展开，且设置入口不可点击',
 QISHUI_RELEASE_SETTINGS_PANEL_UNVERIFIED:'点击发布设置后，发行范围控件未显示',
 QISHUI_RELEASE_ENTRY_UNAVAILABLE:'本次歌曲的「发行全曲」按钮暂不可操作',
 QISHUI_RELEASE_PAGE_UNVERIFIED:'未能确认本次歌曲的官方发行页',
 QISHUI_RELEASE_PUBLISH_UNAVAILABLE:'发行页的「发布歌曲」按钮暂不可操作',
 QISHUI_RELEASE_PREFILLED_AUDIO_INVALID:'汽水官网标记预填的完整版音频校验失败',
 QISHUI_RELEASE_PREFILLED_SONG_INVALID:'汽水官网标记预填歌曲信息校验失败',
 QISHUI_AUTHORIZATION_DIALOG_TIMEOUT:'等待汽水歌曲授权确认超时（90 秒）',
 QISHUI_GENERATION_AMBIGUOUS:'汽水已收到生成操作，但页面候选无法确认本次生成的两首歌曲。请在官网核对结果，不要重复提交',
 QISHUI_GENERATION_START_UNCONFIRMED:'汽水生成操作后，页面未确认出现生成中状态或失败提示。请在官网核对原任务，不要重复提交',
 QISHUI_GENERATION_CANDIDATES_UNCONFIRMED:'汽水生成状态已出现，但进度结束后仍未能读取本次两首歌曲。请在官网核对原任务，不要重复提交',
 QISHUI_GENERATION_TIMEOUT:'汽水已收到生成操作，但 15 分钟内没有确认本次候选歌曲。请在官网核对原任务，不要重复提交',
 QISHUI_GENERATION_DAILY_LIMIT:'今日生成次数已达上限， 明日0点左右重置',
 QISHUI_CANDIDATE_UNAVAILABLE:'汽水作品卡片暂不可操作，请在官网打开本次候选歌曲。',
 QISHUI_STUDIO_MODEL_UNAVAILABLE:'未能在汽水官网选中计划指定的模型，请核对官网模型选项',
 QISHUI_LYRICS_IN_PROGRESS:'正在准备歌词和风格，完成后自动生成歌曲',
 QISHUI_STUDIO_PLAN_INPUT_INVALID:'汽水创作输入不完整或超长，请核对计划配置与本次作词结果',
 QISHUI_STUDIO_SETTINGS_REQUIRED:'请在账号管理保存汽水风格模版',
 QISHUI_STUDIO_SETTINGS_CHANGED:'汽水账号创作设置已变化，请重新读取',
 QISHUI_PROMPT_REQUIRED:'请选择含有效提示词的汽水风格模版',
 QISHUI_STYLE_REQUIRED:'所选汽水风格模版不可用，请重新选择',
 QISHUI_ACCOUNT_REQUIRED:'请重新选择可用的汽水账号',
 TEXT_PROVIDER_CREDITS_REQUIRED:'文本 API 账户余额或可用额度不足，本次 AI 作词已停止。请充值或提高额度，再到配置中心核对 API Key 与计费设置后重新运行。',
 TEXT_PROFILE_OR_PRICE_REQUIRED:'请检查文本模型和计费配置',
 PREVIOUS_WORKFLOW_PENDING:'等待上一轮生成完成',
 WORKFLOW_TWO_RECORDINGS_REQUIRED:'谱乐 AI 只返回了一版音频，请核对原任务',
 WORKFLOW_ARCHIVE_RECORDINGS_CHANGED:'归档前录音发生变更，请恢复原音频后重试归档',
 WORKFLOW_LYRICS_TOO_LONG:'歌词超过谱乐 AI 的 5000 字符上限，请重试 AI 作词',
 TEXT_CONFIGURATION_REQUIRED:'旧记录只保留了通用错误码，无法还原具体原因；新执行可在阶段诊断中查看本地准备信息',
 LYRIC_PLAN_SNAPSHOT_INCOMPLETE:'作词计划缺少冻结的艺人或文本路由信息，请重新保存计划',
 LYRIC_JOB_SETUP_VALIDATION_FAILED:'AI 作词任务在本地参数校验时失败；请求尚未派发，请查看阶段诊断',
 LYRIC_JOB_SETUP_RUNTIME_FAILED:'AI 作词任务在本地初始化时遇到运行错误；请求尚未派发，请查看阶段诊断',
 LYRIC_JOB_SETUP_FAILED:'AI 作词任务未能在本地初始化；请求尚未派发，请查看阶段诊断',
 TEXT_DISPATCH_BLOCKED:'文本请求发出前被拦截，请核对模型配置',
 TEXT_WORKSPACE_CHANGED_BEFORE_DISPATCH:'工作区切换中止了文本请求；本次请求未发送',
 TEXT_DNS_TEMPORARY_FAILURE:'文本服务 DNS 暂时不可用，已安全重试一次仍未发出请求',
 TEXT_DNS_LOOKUP_FAILED:'无法解析文本服务地址；本次请求未发送',
 TEXT_DNS_ADDRESS_REJECTED:'文本服务地址解析结果不安全；请求已拦截',
 TEXT_TLS_FAILED_BEFORE_DISPATCH:'文本服务 HTTPS 校验失败，本次请求未发送',
 TEXT_CONNECT_TIMEOUT_BEFORE_DISPATCH:'连接文本服务超时，本次请求未发送',
 TEXT_CONNECT_FAILED_BEFORE_DISPATCH:'无法连接文本服务，本次请求未发送',
 TEXT_ENDPOINT_REJECTED:'文本服务地址未通过安全校验；本次请求未发送',
 TEXT_NETWORK_DISABLED:'当前运行模式禁用了网络请求',
 TEXT_SECURE_STORAGE_UNAVAILABLE:'本机安全存储不可用，未读取 API 凭据',
 TEXT_CREDENTIAL_STORAGE_READ_FAILED:'无法读取已保存的文本 API 凭据',
 TEXT_CREDENTIAL_STORAGE_DECRYPT_FAILED:'无法解密已保存的文本 API 凭据',
 TEXT_CREDENTIAL_STORAGE_INVALID:'已保存的文本 API 凭据格式无效',
 TEXT_CREDENTIAL_SCOPE:'文本请求的凭据与模型配置不匹配，请核对配置',
 TEXT_CREDENTIAL_FORMAT:'文本 API 凭据格式无效，请核对配置',
 TEXT_REQUEST_PREPARATION_FAILED:'准备文本请求时失败，请核对模型配置',
 TEXT_RESPONSE_METADATA_INVALID:'模型回复缺少有效回执或结束信息',
 TEXT_RESPONSE_RECEIPT_MISSING:'模型回复缺少回执编号',
 TEXT_HTTP_RESPONSE_INVALID:'模型服务返回异常 HTTP 状态',
 TEXT_OUTCOME_UNKNOWN:'模型调用结果待核对',
 TEXT_HTTP_TIMEOUT_AFTER_DISPATCH:'文本请求已开始发送，但等待响应超时；服务商可能已受理',
 TEXT_HTTP_CONNECTION_RESET_AFTER_DISPATCH:'文本请求已开始发送，但连接被重置；服务商可能已受理',
 TEXT_HTTP_RESPONSE_INVALID_AFTER_DISPATCH:'文本请求已开始发送，但响应内容不完整；服务商可能已受理',
 TEXT_HTTP_REQUEST_FAILED_AFTER_DISPATCH:'文本请求已开始发送，但未取得完整响应；服务商可能已受理',
 TEXT_USAGE_UNKNOWN:'模型用量待核对',
 TEXT_OUTPUT_TRUNCATED:'模型输出达到长度上限',
 TEXT_OUTPUT_INTERRUPTED:'模型生成中断',
 TEXT_PROCESS_INTERRUPTED:'作词请求因进程中断，回执待核对',
 PLAN_TASK_OWNED_RUN:'请在任务中心停止这次执行',
 TEXT_CONTENT_INVALID:'模型回复为空或格式不完整',
 TEXT_CONTENT_FILTERED:'模型服务拦截了本次内容',
 LYRIC_RESULT_INVALID:'模型返回的作词内容格式不完整',
 WORKFLOW_DOWNLOAD_STOPPED:'已停止下载',
 WORKFLOW_STAGE_STOPPED:'已停止后续阶段',
 MUSIC_ROUTE_CONFIRMATION_MISMATCH:'音乐配置已变化，请重新核对授权',
 NOT_FOUND:'找不到该计划，请刷新列表',
 PLAN_DELETED:'该计划已删除',
 LYRIC_REVIEW_INVALID:'旧作词记录的评分格式未通过校验；请重新评分并核对结果',
 LYRIC_SCORE_BELOW_THRESHOLD:'改写次数已用完，评审未达标',
  LYRIC_CROSS_SONG_DUPLICATE:'歌词与同一提示词引擎近期采用稿存在重复片段；该稿未采用。',
  LYRIC_CROSS_SONG_DUPLICATE_RETRYING:'发现与同一提示词引擎近期采用稿重复的歌词片段，正在独立重写整稿。',
  LYRIC_CROSS_SONG_DUPLICATE_RETRIES_EXHAUSTED:'独立重写后仍与同一提示词引擎近期采用稿重复；本稿未采用。',
  LYRIC_CROSS_SONG_DUPLICATE_BUDGET_INSUFFICIENT:'检测到重复歌词，但本次预算不足以继续独立重写；重复稿未采用。',
  LYRIC_CROSS_SONG_DUPLICATE_REWRITE_FAILED:'避重重写未能完成；原重复稿未采用。请根据下方模型诊断重新执行。',
  LYRIC_CROSS_SONG_DUPLICATE_PROMPT_TOO_LARGE:'避重重写提示超过模型输入限制；原重复稿未采用。请检查提示词引擎长度。',
  LYRIC_NO_COMPLIANT_VERSION:'改写后仍没有语种核验通过的稿件，未采用不合规稿。',
 LYRIC_BEST_DRAFT_ADOPTED:'已采用最高分稿',
 LYRIC_RETRY_DRAFT_UNAVAILABLE:'本次作词底稿不可用，请核对计划配置',
 LYRIC_REWRITE_UNCHANGED:'改写返回了已有歌词，请重试当前阶段',
 MUSIC_SUBMISSION_TIMEOUT:'等待谱乐回执超时，正在查找原任务',
 MUSIC_RECEIPT_INVALID:'回执缺少可用的歌曲 ID',
 PROFILE_REVISION_CHANGED:'执行使用的配置已变更，请核对',
 MUSIC_HISTORY_NOT_FOUND:'谱乐历史暂无匹配',
 MUSIC_HISTORY_AMBIGUOUS:'多条历史结果可能对应同一次提交',
 MUSIC_HISTORY_UNAVAILABLE:'暂时无法读取谱乐历史',
 MUSIC_HISTORY_CHECK_REQUESTED:'正在查询原谱乐任务',
 MUSIC_HISTORY_PAIR_ORDER_UNAVAILABLE:'历史记录缺少 A/B 顺序，请核对原谱乐任务',
});
