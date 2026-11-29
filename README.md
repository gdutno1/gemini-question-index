# Gemini / ChatGPT 对话侧边快速索引

在 Gemini 网页版和 ChatGPT 网页版的普通聊天中，右侧会显示一个可折叠的提问目录。长对话里想回看某一轮时，点目录里的提问就能跳回原消息。

**[从 GitHub 安装或更新](https://raw.githubusercontent.com/gdutno1/gemini-question-index/main/gemini-question-index.user.js)** · [Greasy Fork](https://greasyfork.org/zh-CN/scripts/606844) · [English](#english) · [反馈问题](https://github.com/gdutno1/gemini-question-index/issues)

![右侧提问目录展开，第二条提问被选中，对应的消息气泡被高亮](preview.png)

*Gemini 旧版目录示意图使用合成对话内容。*

## 使用方法

- 右侧「提问目录」默认收起，标题显示当前对话已加载的提问数量。鼠标移到标题上时展开，移出整个目录时收起。也可触屏轻点标题，或用键盘聚焦标题后按 Enter 展开或收起。
- 条目按提问顺序排列。点任一条，页面会滚动到原提问并短暂高亮。鼠标悬停在条目上可看完整提问。
- 点击条目右侧的「☆」加星标，文字会变成琥珀色。再次点击「★」可取消。带有消息 ID 的提问在刷新页面或重新打开对话后会保留星标。
- 发送新提问、修改提问或切换对话后，目录会随页面更新。长对话里可以先向上滚动加载更早的消息，必要时点「刷新」重新读取目录。
- ChatGPT 长对话中，目录会记住本次打开对话以来已读取的提问。点目录条目会沿聊天记录滚动，可以用鼠标滚轮中断。

## 安装

1. 在 Edge 或 Chrome 中安装 [Tampermonkey（篡改猴）](https://www.tampermonkey.net/)。
2. 在浏览器的扩展管理页打开篡改猴的详情，开启「允许用户脚本」。这个选项的位置因浏览器版本而异，可查看 [Tampermonkey 权限说明](https://www.tampermonkey.net/faq.php?locale=zh_CN&q=Q209)。
3. 打开上方的 GitHub 安装链接，在篡改猴显示的安装页确认安装或更新。若之前从 Greasy Fork 安装，可用此链接更新已有脚本。
4. 打开或刷新 Gemini 或 ChatGPT 的聊天页面。有提问后，在右侧查看目录。 [Gemini](https://gemini.google.com/) · [ChatGPT](https://chatgpt.com/)

如果浏览器直接显示源代码，可以在篡改猴管理面板新建脚本，粘贴完整的 [脚本源码](https://raw.githubusercontent.com/gdutno1/gemini-question-index/main/gemini-question-index.user.js) 并保存。

## 工作范围

脚本在 `gemini.google.com` 和 `chatgpt.com` 运行，直接读取当前聊天页面里已加载的提问。持久星标保存在篡改猴的脚本数据中，记录星标所对应的消息标识。聊天正文只在当前页面内处理。脚本没有外部代码依赖。

项目由 [@gdutno1](https://github.com/gdutno1) 发布和维护。初版用 Gemini 辅助编写，后续由 Codex 协助修改和测试。欢迎安装使用并分享安装链接。

## English

Gemini / ChatGPT Question Index adds a collapsible list of your prompts to the right side of Gemini and regular ChatGPT chats. Select a prompt to scroll to the original message and briefly highlight it. In ChatGPT, the list remembers prompts as you scroll or jump within the current chat. The panel labels are in Simplified Chinese.

1. Install [Tampermonkey](https://www.tampermonkey.net/) for Edge or Chrome.
2. Enable **Allow User Scripts** in the browser's extension settings for Tampermonkey. See [Tampermonkey's permission guide](https://www.tampermonkey.net/faq.php?q=Q209).
3. Install or update the script [directly from GitHub](https://raw.githubusercontent.com/gdutno1/gemini-question-index/main/gemini-question-index.user.js), then confirm in Tampermonkey.
4. Open or reload a chat with prompts. Hover over **提问目录** to open the list and move the pointer outside the outline to close it. You can also tap the heading or focus it and press Enter. Select **刷新** to refresh the list manually. [Gemini](https://gemini.google.com/) · [ChatGPT](https://chatgpt.com/)

Select **☆** beside a prompt to star it and highlight its text in amber. Select **★** to remove the star. Stars for prompts with message IDs persist in Tampermonkey's script storage. The script processes chat text in the current tab and has no external dependencies.

Published and maintained by [@gdutno1](https://github.com/gdutno1). AI assistance was used to write, revise, and test the script.
