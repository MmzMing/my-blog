/**
 * 黑猫鼠标开关：灵动岛设置面板写入根节点 data-cat-cursor 并派发事件，
 * 猫控制器在启动时读取该属性、之后监听事件来启停。
 */
export const CAT_CURSOR_TOGGLE_EVENT = "cat-cursor:toggle";

export function setCatCursorEnabled(enabled: boolean): void {
	document.documentElement.dataset.catCursor = enabled ? "on" : "off";
	window.dispatchEvent(new Event(CAT_CURSOR_TOGGLE_EVENT));
}

export function isCatCursorEnabled(): boolean {
	return document.documentElement.dataset.catCursor !== "off";
}
