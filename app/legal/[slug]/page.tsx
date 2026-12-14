import { notFound } from "next/navigation";
import Link from "next/link";
import { LanguageSwitch } from "@/components/LocaleProvider";
import { CHECKOUT_POLICY_VERSION } from "@/lib/checkout-consent";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { localizedPath,translate } from "@/lib/i18n";
import styles from "./PolicyPage.module.css";

const documents = {
  privacy: {
    title: "隐私政策",
    updated: "2026年10月17日",
    sections: [
      ["我们收集什么", "为保存和生成装修方案，方寸会处理你的登录标识、邮箱、户型图、家电参考图、房间尺寸、编辑记录、生成结果、支付状态以及必要的错误日志。我们不要求上传身份证、房产证或与设计无关的个人资料。"],
      ["为什么使用", "数据仅用于账户登录、跨设备恢复项目、生成与编辑效果图、发放权益、处理客服和保障系统安全。上传的图片会发送给受约束的 AI 服务完成用户主动请求的识别或生成。"],
      ["保存与分享", "结构化项目数据保存在数据库，图片保存在对象存储。分享链接与编辑凭证分离，用户可以随时使旧链接失效。不要在户型图中保留姓名、电话、精确门牌等无关信息。"],
      ["你的权利", "你可以在账户面板中查看自己的项目、撤销分享链接、联系客服，并永久删除户型图、效果图和项目记录。为满足财务与争议处理要求，已发生的订单会保留必要的脱敏交易记录。"],
      ["滥用防护计数", "为控制自动识别的异常消耗，我们保留不含图纸内容、邮箱或原始账户及项目编号的请求计数。删除项目或账户不会清零当日计数。次数按 UTC 日重置；后台任务清理当前 UTC 日及前两个 UTC 日以外的记录。"],
      ["安全与未成年人", "我们采用服务端权限校验、文件内容校验、签名回调和访问隔离。方寸面向具备完全民事行为能力的装修消费者，不主动面向未成年人提供付费服务。"],
    ],
  },
  terms: {
    title: "用户协议",
    updated: "2026年8月27日",
    sections: [
      ["服务内容", "方寸提供面向普通装修消费者的户型理解、风格探索、家电摆放、空间调整意向和 AI 效果图服务，不提供施工承包、工程监理、结构鉴定或法定设计签章。"],
      ["账户与使用", "项目仅归属于当前登录账户。你应确保上传资料拥有合法使用权，不得上传违法内容、他人隐私或用于绕过建筑安全要求。"],
      ["费用与权益", "产品只提供按套购买和永久买断，不设置包月或自动续费。买断指永久开放产品功能；第三方 AI 算力属于持续消耗，附赠额度用完后可按页面公示规则补充。"],
      ["AI 输出", "效果图可能存在误差、遗漏或不一致。用户必须在施工、购买定制产品或拆改前完成现场复尺，并由有资质人员确认结构、消防、水电、燃气及物业要求。"],
      ["服务变更", "价格、模型和功能可能迭代，但已购买权益以订单记录和购买时说明为准。重大变化会在产品内提前说明。"],
    ],
  },
  refund: {
    title: "退款说明",
    updated: "2026年8月27日",
    sections: [
      ["未使用权益", "购买后尚未消耗任何生成额度、且未产生定制化 AI 结果时，可通过客服提交退款申请。退款原路返回，具体到账时间取决于支付渠道。"],
      ["已经开始生成", "AI 生成属于即时数字化定制服务。任务已经成功开始并产生第三方算力成本后，对应已使用额度通常不支持无理由退款；任务最终失败且未产出结果时，系统自动退回额度。"],
      ["重复扣款与异常", "重复扣款、金额不一致、支付成功但权益未到账等情况可提交订单信息，核实后退款或补发权益。支付回调采用签名校验和幂等处理，不会因渠道重复通知重复发放。"],
      ["买断退款", "永久买断退款获批后，买断状态与未使用的附赠额度会同步撤销；已经消耗的定制服务成本可能从退款金额中扣除，并在处理前向用户说明。"],
    ],
  },
  "ai-disclaimer": {
    title: "AI 效果图与施工安全声明",
    updated: "2026年8月27日",
    sections: [
      ["效果图不是施工图", "所有图片用于装修构想和沟通，不包含完整节点、材料工艺、机电定位、荷载、消防或施工许可信息，不能直接指导施工。"],
      ["墙体拆改", "AI 不能仅凭户型截图可靠判断承重墙、剪力墙、配重墙、管井或不可迁移管线。拆墙前必须取得原始结构图、物业许可，并由具备资质的专业人员现场确认。"],
      ["尺寸与产品", "家电和家具的数字摆放用于检查大致比例与视觉关系。下单、开孔、定制柜体和安装前必须以现场复尺、厂家安装图和安全间距要求为准。"],
      ["用户确认", "使用拆改和生成能力表示你理解这些边界。若图纸信息不足，系统会要求人工校准或拒绝自动判断，而不会把低置信度推测包装为确定结论。"],
    ],
  },
} as const;

type Props={params:Promise<{slug:string}>};
function policyDocument(slug:string){return Object.hasOwn(documents,slug)?documents[slug as keyof typeof documents]:null;}
async function policyLocale(){return (await headers()).get("x-fangcun-ui-locale")==="en"?"en" as const:"zh" as const;}
export async function generateMetadata({params}:Props):Promise<Metadata>{
  const {slug}=await params,document=policyDocument(slug);if(!document)notFound();
  const locale=await policyLocale(),title=`${translate(document.title,locale)} | ${locale==="en"?"Fangcun":"方寸"}`;
  const description=locale==="en"?"Read Fangcun's service policies and find help with your project or purchase.":"查看方寸服务说明，以及方案与订单问题的帮助入口。";
  return {title,description,alternates:{canonical:localizedPath(`/legal/${slug}`,locale),languages:{en:`/en/legal/${slug}`,"zh-CN":`/zh/legal/${slug}`}},openGraph:{title,description,locale:locale==="en"?"en_US":"zh_CN",images:[]},twitter:{card:"summary",title,description,images:[]}};
}

export default async function LegalPage({ params }: Props) {
  const { slug } = await params;
  const document = policyDocument(slug);
  if (!document) notFound();
  const locale=await policyLocale(),en=locale==="en",t=(value:string)=>translate(value,locale);
  const links=Object.entries(documents);
  return <main className="legal-page">
    <div className="policy-nav"><Link href={localizedPath("/",locale)}>{t("← 返回方寸")}</Link><LanguageSwitch /></div>
    <header><span>{t("方寸 · 消费者说明")}</span><h1>{t(document.title)}</h1><p>{t("更新日期：")}{t(document.updated)}</p><p>{t("协议版本：")}{CHECKOUT_POLICY_VERSION}</p></header>
    <nav className={styles.documents} aria-label={en?"Service policies":"服务说明导航"}>{links.map(([key,item])=><Link key={key} href={localizedPath(`/legal/${key}`,locale)} aria-current={key===slug?"page":undefined}>{t(item.title)}</Link>)}</nav>
    <div className={styles.tools}><details className={styles.contents}><summary>{en?"Jump to a section":"查看本页目录"}</summary><nav aria-label={en?"On this page":"本页目录"}><ol>{document.sections.map(([title],index)=><li key={title}><a href={`#policy-section-${index+1}`}>{t(title)}</a></li>)}</ol></nav></details><a className={styles.helpLink} href="#policy-help">{en?"Find support":"查找帮助入口"}</a></div>
    {document.sections.map(([title,content],index)=><section className={styles.section} id={`policy-section-${index+1}`} tabIndex={-1} key={title}><h2>{t(title)}</h2><p>{t(content)}</p></section>)}
    <aside className={styles.help} id="policy-help" tabIndex={-1}><h2>{en?"Help with a project or purchase":"方案或订单遇到问题？"}</h2><ol><li>{en?"Sign in with your original account. Open the studio, choose Your account, then Help with your project.":"使用原账户登录，打开工作台，选择“我的账户”，在“项目与订单帮助”中提交问题。"}</li><li>{en?"For a paid order's refund inquiry, use Ask about a refund in Your orders. For other order issues, include the order reference in your description.":"咨询已付款订单的退款条件时，请在“购买记录”选择“退款咨询”。其他订单问题可在描述中填写订单号。"}</li></ol><Link href={localizedPath("/studio",locale)}>{en?"Open the studio":"打开工作台"}</Link><small>{en?"Do not send passwords, full card details or identity documents. Sending a support request is not a refund approval.":"不要发送密码、完整银行卡资料或证件。提交客服问题不代表退款已批准。"}</small></aside>
    <footer>{links.map(([key,item])=><Link key={key} href={localizedPath(`/legal/${key}`,locale)}>{t(item.title)}</Link>)}</footer>
  </main>;
}
