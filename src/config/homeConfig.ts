import type { HomeConfig } from "../types/config";

export const homeConfig: HomeConfig = {
	// 资料卡横幅图（导航 Logo 资料卡第一层）
	// 留空则回退为「站长头像模糊放大」当背景
	avatarBanner: "/assets/images/avatar-banner.webp",

	// 名字
	name: "MmzMing",

	// 首页展示名字（留空则使用 name）
	displayName: "MmzMing",

	// 职业/身份标签
	occupation: "全干工程师 / 技术博主",

	// 个人签名（移动端首页与页脚展示首条）
	bio: ["且视他人之疑目如盏盏鬼火，大胆地去走你的夜路"],

	hero: {
		mosaic: {
			rows: 4,
			columns: 6,
			seed: 20260814,
			scrub: 0.45,
			// 横向展开、逐行展开和六组拼合各有行程，保留后半段照片与角色的速度
			desktopScrollDistance: 4750,
			desktopDialogueTailDistance: 240,
			desktopMinViewports: 6,
			interactionHold: 0.06,
		},
		// 第二屏「订阅与联系」缩略态展示的平台，取 links 中同名链接。
		contact: {
			platform: "B站",
		},
		sticker: {
			image: "/assets/images/home/doll.avif",
			alt: "黑猫角色贴纸",
			sounds: {
				press: "/assets/doll-press.mp3",
				loosen: "/assets/doll-loosen.mp3",
			},
		},
		// 拼合完成后的照片态：主图平面倾斜并左移，右侧三张介绍卡片错峰倒下；
		// overlay 会在落位后从下方滑入叠在照片下缘，image 留空不显示；
		// author 填了就在图片右上角显示作者小标牌，留空不显示
		photo: {
			main: {
				image: "/assets/images/home/home.avif",
				author: "by 冰冰坚老师",
			},
			overlay: {
				image: "/assets/images/home/home2.avif",
				author: "by 冰冰坚老师",
			},
			intro: {
				direction: "站点专研方向Java后端、前端、Agent和Python",
				hobby: "站长也是一位养鱼人，有共同爱好大佬可以关注一下哦",
				bio: "站点纯Vibe Coding，博文也是大多数由AI总结",
			},
		},
		// 左下角角色的想法气泡：首次出现自动冒第一句，之后点击角色逐句弹出，末句后从头循环
		dialogue: {
			enabled: true,
			lines: [
				"欸——来客人了喵～随便坐，别客气。",
				"我是喵墩，老爸在摸鱼，这儿归我管了喵～",
				"这站的配色是他调的吧，审美这事喵墩不评价。",
				"老爸自称全栈，其实是半桶水，俗称「全干工程师」喵。",
				"前端后端都只会一点点，剩下全靠嘴硬撑着喵。",
				"整站基本是 AI 搓出来的，他喵爪都没动几下，还搁那儿邀功喵。",
				"别被他的技术术语唬住，八成他自己也半懂喵。～",
				"傻爸爸最近在捣鼓 Agent，不知道又要整啥活喵。",
				"角落里藏着不少彩蛋，站点还热乎着，刚出锅的，小心烫爪喵。",
				"感兴趣可以加 QQ 群喵，放心，傻爸爸不咬人的。",
			],
		},
		// 桌面首屏照片态的玻璃雨珠与水花。
		rain: {
			enabled: true,
			intensity: 0.6,
			// 留空则随主题自动取色（暗色→白 / 浅色→深灰）；也可填 "#7fb0ff" 或 "127,176,255"
			color: "#ffffff",
		},
	},

	// 桌面端影像叙事：技术栈揭示 → 横向行记
	homeBlinds: {
		enabled: true,
		reveal: {
			backgroundImage: "/assets/images/home-blinds/act1/1.webp",
			// 第一幕：介绍个人技术站的正文。花括号包裹的词会以主题色高亮，
			// 普通词随滚动逐个消失，剩下的技术栈词再飞向中央列表；花括号内不要换行。
			intro: {
				text: "最早学的是 {JAVA}，后来顺手会一点 {DOCKER}，为了做全栈又开始碰 {VUE}。上班写得最多的却是几百行又长又臭的 {MYSQL}，维护起来像考古，改一行都怕把线上送走。2026 年 AI 发展太快了，为避免现在就被创飞，现在也开始深入 {PYTHON} 和 {AI AGENT} 的学习。技术栈越学越杂，头发越来越少。",
				// 技术栈图标与胶囊主色，键名与正文高亮词一致
				skills: {
					JAVA: { icon: "fa7-brands:java", color: "#e76f51" },
					DOCKER: { icon: "fa7-brands:docker", color: "#2496ed" },
					VUE: { icon: "fa7-brands:vuejs", color: "#42b883" },
					MYSQL: { icon: "material-symbols:database", color: "#00758f" },
					"AI AGENT": {
						icon: "andrsrxn:agent",
						color: "#14b8a6",
					},
					PYTHON: { icon: "fa7-brands:python", color: "#3776ab" },
				},
				// 图片垂直展开时左上角的「以」、右下角的「及」
				also: { left: "以", right: "及" },
				// 图片上的三个编号分别引到两侧批注。
				aside: [
					{ text: "还染上了AI绘图", side: "top-left" },
					{ text: "佬，KKT，球画师串😍", side: "bottom-left" },
					{
						text: "佬，有原图吗，怎么画得如此美味👍",
						side: "right",
					},
				],
			},
			// 第一幕两侧时间轴（与正文配置分开）：按年份轮询展示技术栈学习路线，
			// 随滚动从视口底部滑到顶部，可自由增减条数
			timeline: [
				{
					label: "JAVA 全家桶",
					year: "2024 · Redis / Spring / MongoDB / Oracle",
				},
				{
					label: "VUE 前端",
					year: "2025 · Vue / Vite / Pinia",
				},
				{
					label: "PYTHON 学习",
					year: "2026 · Python / AI Agent",
				},
			],
		},
		scenes: {
			scrollDistance: 5200,
			// 首幅与上一幕共用 reveal.backgroundImage，末幅的 image 同时用作结尾明信片。
			// 每幅可单独设置 burnCover（烧蚀前的图）和 sticker（贴图），省略对应字段即可移除效果。
			// 标题按换行符分行，日期可选。
			composite: {
				title: "Hello,\nworld.",
				sticker: "/assets/images/home-blinds/act2/milk-tea.webp",
				description: "敲下第一行代码，我在网上盖了间小屋。",
				alt: "蓝发少女从松枝间探出头来",
				date: "2026 / 05 / 07",
			},
			items: [
				{
					title: "Anybody\nhome?",
					description: "门牌挂好了。第一个敲门的，会是谁？",
					image: "/assets/images/home-blinds/act2/violet-eyes.webp",
					burnCover: "/assets/images/home-blinds/act2/flowers.webp",
					alt: "鲜红双瞳的少女凑近镜头，手指轻触嘴角微笑",
					date: "2026 / 06 / 10",
				},
				{
					title: "Come\non in.",
					description: "窗边还有个位置，留给你。",
					image: "/assets/images/home-blinds/act2/window-interview.webp",
					alt: "昏暗酒吧里，紫发红瞳的少女倚着吧台，手中握着酒瓶与酒杯",
					sticker: "/assets/images/aut-master.webp",
				},
				{
					title: "Be right\nback.",
					description: "说好只离开一会儿，窗台却落了灰。",
					image: "/assets/images/home-blinds/act2/2.avif",
					alt: "穿红色外套的少女站在逆光里",
					date: "2026 / 06 / 21",
				},
				{
					title: "Lights\non!",
					description: "八月的一个晚上，小屋又亮起了灯。",
					image: "/assets/images/home-blinds/act2/3.avif",
					burnCover: "/assets/images/home-blinds/act2/pink-sword.webp",
					alt: "烟花绽开，少女抱着一只黑猫",
					sticker: "/assets/images/home-blinds/act2/cat-sticker.webp",
					date: "2026 / 08 / 18",
				},
				{
					title: "See you\ndown the\nroad.",
					description: "月亮升起来的时候，我朝你挥了挥手。",
					image: "/assets/images/home-blinds/act2/golden-hall.webp",
					sticker: "/assets/images/home-blinds/act2/chair-sticker.webp",
					alt: "暖金色灯光下，少女在人群中微笑",
					date: "2026 / 09 / 01",
				},
				{
					title: "And away\nwe go.",
					description: "下一程，跟着鸽群去看看。",
					image: "/assets/images/home-blinds/act2/seaside-postcard.webp",
					alt: "阳光洒在海面上，蓝发少女在码头笑着抬手致意",
				},
			],
		},
	},

	// 链接配置
	// 已经预装的图标集：fa7-brands，fa7-regular，fa7-solid，material-symbols，simple-icons
	// 访问https://icones.js.org/ 获取图标代码，
	// 如果想使用尚未包含相应的图标集，则需要安装它
	// `pnpm add @iconify-json/<icon-set-name>`
	links: [
		{
			name: "qq",
			icon: "fa7-brands:qq",
			url: "https://qm.qq.com/q/2R07cjGTZ0",
			color: "#12B7F6",
		},
		{
			name: "B站",
			icon: "fa7-brands:bilibili",
			url: "https://space.bilibili.com/15446538",
			color: "#FB7299",
		},
		{
			name: "GitHub",
			icon: "fa7-brands:github",
			url: "https://github.com/MmzMing",
			color: "#1F6FEB",
		},
		{
			name: "站内留言",
			icon: "material-symbols:chat-rounded",
			url: "/guestbook/",
			color: "#B8FF1F",
		},
		{
			name: "RSS",
			icon: "fa7-solid:rss",
			url: "/rss/",
			color: "#F26522",
		},
	],
};
