/** 评论区排序方式：asc 正序（最早在前）、desc 倒序（最新在前）、hot 按热度 */
export type CommentSort = "asc" | "desc" | "hot";

/** 评论作者信息，聚合 Waline 返回的用户字段与 UA 指纹 */
export interface CommentAuthor {
	nick: string;
	avatar: string;
	link?: string;
	label?: string;
	level?: number;
	isAdmin: boolean;
	/** 归属地，服务端关闭区域解析时为空 */
	addr?: string;
	browser?: string;
	os?: string;
}

/**
 * 评论区渲染用的评论节点。
 * 根评论的 children 为该根下全部回复；回复自身不再嵌套，与 Waline 一级楼中楼结构一致。
 */
export interface CommentNode {
	objectId: number;
	/** 所属根评论 id，回复时作为 rid 提交 */
	rootId: number;
	/** 被回复评论 id，回复时作为 pid 提交 */
	pid?: number;
	/** 被回复者昵称，用于回复输入框的引用提示 */
	replyToNick?: string;
	/** 服务端渲染好的 HTML 正文 */
	content: string;
	/** 原始 Markdown（服务端 orig 字段），用于编辑时回填 */
	raw?: string;
	createdAt: number;
	like: number;
	status?: "approved" | "waiting" | "spam";
	sticky: boolean;
	author: CommentAuthor;
	children: CommentNode[];
	/** 登录用户 id，用于判断当前用户能否删除自己的评论 */
	userId?: number;
}
