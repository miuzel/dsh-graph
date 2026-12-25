    // g-270 / g-275：Markdown 共享解析、渲染与模式切换控件模块
    // 供目标描述（goal-modal.js）与卡片抽屉（card-drawer.js）共同复用

    // g-385：代码围栏感知的小节切分（客户端与 core 的 computeClosedFenceMask 同一口径）。
    // mask[i]=true 表示第 i 行处于「有效闭合围栏」内（含围栏标记行）：
    // 同字符才配对（``` 与 ~~~ 不混用）、闭合长度必须 ≥ 开启长度、闭合行除标记外无其余内容；
    // 未闭合围栏退化为普通文本行（与 core sectionText 一致，避免合法四反引号围栏让后续 ## 小节失踪）。
    function computeClosedFenceMask(lines) {
      const mask = new Array(lines.length).fill(false);
      const fencePattern = /^(`{3,}|~{3,})/;
      let i = 0;
      while (i < lines.length) {
        const match = lines[i].trimStart().match(fencePattern);
        if (match) {
          const fenceChar = match[1][0];
          const fenceLen = match[1].length;
          let closeIdx = -1;
          for (let j = i + 1; j < lines.length; j++) {
            const nextMatch = lines[j].trimStart().match(fencePattern);
            if (nextMatch && nextMatch[1][0] === fenceChar && nextMatch[1].length >= fenceLen) {
              if (lines[j].trimStart().slice(nextMatch[1].length).trim() === "") {
                closeIdx = j;
              }
              break;
            }
          }
          if (closeIdx !== -1) {
            for (let k = i; k <= closeIdx; k++) mask[k] = true;
            i = closeIdx + 1;
            continue;
          }
        }
        i++;
      }
      return mask;
    }

    // g-736：目标描述里的图片附件渲染（最小版）。
    // 白名单单一真源仍在 core：`description_attachments` 是 goalDetail 下发的
    // 安全元数据（name/exists/previewable/contentType）；客户端只认 `previewable === true`，
    // 不按扩展名猜。非图片引用仍按普通 @att 链接渲染（点击走 /api/dsh-graph/attachment）。
    // 渲染为纯 React 元素（零 innerHTML），src 走 graphUrl（同源 + 带 workspace 参数）。
    function descriptionAttachmentInfo(attachments, name) {
      const list = Array.isArray(attachments) ? attachments : attachments && Array.isArray(attachments.list) ? attachments.list : [];
      for (const a of list) {
        if (a && a.name === name) return a;
      }
      return null;
    }

    /** 是否为可内联在描述里的图片：只认 core 下发的 previewable（唯一真源）。 */
    function isDescriptionImageAttachment(attachments, name) {
      const info = descriptionAttachmentInfo(attachments, name);
      return !!(info && info.previewable === true);
    }

    /**
     * 渲染描述图片附件节点（img + 缺失/失败占位）。
     * 存在且可预览 → <img loading=lazy decoding=async>；缺失 → 固定文案占位；
     * 加载失败 → onError 后降级为链接（不破坏描述阅读）。
     */
    function descriptionImageNode(attName, attachments, key) {
      const info = descriptionAttachmentInfo(attachments, attName);
      const exists = !!(info && info.exists === true);
      const src = graphUrl("/api/dsh-graph/attachment?name=" + encodeURIComponent(attName));
      if (!exists) {
        return h("span", {
          key,
          className: "dg-desc-att-missing",
          style: { ...S.meta, fontSize: 11, opacity: 0.8 },
          title: dgT("attachment.missing") + " @att/" + attName,
        }, dgT("attachment.missing") + "：@att/" + attName);
      }
      return h(ImageAttachmentFigure, { key, attName, src });
    }

    /** 图片附件图：懒加载 + 失败降级为链接（React 组件，独立 hook 作用域）。 */
    function ImageAttachmentFigure(props) {
      const [failed, setFailed] = React.useState(false);
      const { attName, src } = props;
      if (failed || !src) {
        return h("a", {
          className: "dg-desc-att-link",
          href: src || graphUrl("/api/dsh-graph/attachment?name=" + encodeURIComponent(attName)),
          target: "_blank",
          rel: "noopener noreferrer",
          style: { color: "var(--dsw-alias-label-link, #4c8dff)", textDecoration: "underline" },
        }, "@att/" + attName);
      }
      return h("img", {
        className: "dg-desc-att-img",
        src,
        alt: dgT("proof.imageAlt", { name: attName }),
        loading: "lazy",
        decoding: "async",
        onError: () => setFailed(true),
        style: { maxWidth: "100%", maxHeight: 360, objectFit: "contain", display: "block", margin: "4px 0", borderRadius: 4 },
      });
    }

    /** 文本里是否引用了 core 判定为可预览的图片附件（用于决定走内置渲染器还是 DSH MarkdownText）。 */
    function hasDescriptionImageRef(text, attachments) {
      if (!text || typeof text !== "string") return false;
      const list = Array.isArray(attachments) ? attachments : attachments && Array.isArray(attachments.list) ? attachments.list : [];
      if (list.length === 0) return false;
      const re = /@att\/([A-Za-z0-9._\-\/]+)/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (isDescriptionImageAttachment(attachments, m[1])) return true;
      }
      return false;
    }

    // g-270：轻量行内 Markdown 解析器（纯 React 元素树，零 innerHTML，天然免疫 XSS）
    function parseInlineMarkdown(text, attachments) {
      if (!text) return [];
      const tokens = [];
      const regex = /(`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|(@att\/[a-zA-Z0-9_./-]+)|\[([^\]]+)\]\(([^)]+)\))/g;
      let lastIndex = 0;
      let match;
      let key = 0;

      while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
          tokens.push(text.slice(lastIndex, match.index));
        }
        const [full, , code, bold, italic, attRef, linkText, linkUrl] = match;
        if (code !== undefined) {
          tokens.push(h("code", {
            key: `c-${key++}`,
            style: {
              background: "var(--dsw-alias-fill-tsp-secondary, rgba(128,128,128,.15))",
              padding: "1px 4px",
              borderRadius: 3,
              fontSize: "0.9em",
              fontFamily: "var(--ds-font-family-code, monospace)",
            }
          }, code));
        } else if (bold !== undefined) {
          tokens.push(h("strong", { key: `b-${key++}` }, parseInlineMarkdown(bold, attachments)));
        } else if (italic !== undefined) {
          tokens.push(h("em", { key: `i-${key++}` }, italic));
        } else if (attRef !== undefined) {
          const attName = attRef.slice(5);
          if (isDescriptionImageAttachment(attachments, attName)) {
            tokens.push(descriptionImageNode(attName, attachments, `att-img-${key++}`));
          } else {
            tokens.push(h("a", {
              key: `att-${key++}`,
              href: graphUrl("/api/dsh-graph/attachment?name=" + encodeURIComponent(attName)),
              target: "_blank",
              rel: "noopener noreferrer",
              title: dgT("common.open"),
              style: { color: "var(--dsw-alias-label-link, #4c8dff)", textDecoration: "underline" }
            }, attRef));
          }
        } else if (linkText !== undefined && linkUrl !== undefined) {
          const safeUrl = /^(https?:|\/|\.\/|\.\.\/)/i.test(linkUrl.trim()) ? linkUrl.trim() : "#";
          tokens.push(h("a", {
            key: `a-${key++}`,
            href: safeUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            style: { color: "var(--dsw-alias-label-link, #4c8dff)", textDecoration: "underline" }
          }, linkText));
        }
        lastIndex = regex.lastIndex;
      }
      if (lastIndex < text.length) {
        tokens.push(text.slice(lastIndex));
      }
      return tokens.length === 1 && typeof tokens[0] === "string" ? tokens[0] : tokens;
    }

    // g-270：轻量 Markdown 块级解析器（标题、列表、代码块、引用、段落）
    function renderSimpleMarkdown(rawText, attachments) {
      if (!rawText) return null;
      const lines = rawText.split("\n");
      const elements = [];
      let key = 0;
      let i = 0;

      while (i < lines.length) {
        const line = lines[i];

        // 1. 代码块 ``` 或 ~~~
        const fenceMatch = /^([ \t]*)(`{3,}|~{3,})(\w*)/.exec(line);
        if (fenceMatch) {
          const fence = fenceMatch[2];
          const codeLines = [];
          i++;
          while (i < lines.length) {
            if (lines[i].trimStart().startsWith(fence)) {
              i++;
              break;
            }
            codeLines.push(lines[i]);
            i++;
          }
          elements.push(
            h("pre", {
              key: `pre-${key++}`,
              style: {
                background: "var(--dsw-alias-fill-tsp-secondary, rgba(128,128,128,.12))",
                padding: "8px 12px",
                borderRadius: 6,
                fontSize: 11,
                fontFamily: "var(--ds-font-family-code, monospace)",
                overflowX: "auto",
                margin: "6px 0",
                whiteSpace: "pre-wrap",
                lineHeight: 1.4,
              }
            }, h("code", null, codeLines.join("\n")))
          );
          continue;
        }

        // 2. 标题（# 至 ######）
        const headingMatch = /^([ \t]{0,3})(#{1,6})[ \t]+(.*)$/.exec(line);
        if (headingMatch) {
          const level = headingMatch[2].length;
          const headingContent = headingMatch[3].trim();
          const fontSize = level === 1 ? 15 : level === 2 ? 14 : level === 3 ? 13 : 12;
          elements.push(
            h("div", {
              key: `h-${key++}`,
              style: {
                fontWeight: 600,
                fontSize,
                margin: "8px 0 4px",
                color: "var(--dsw-alias-label-primary, inherit)",
              }
            }, parseInlineMarkdown(headingContent, attachments))
          );
          i++;
          continue;
        }

        // 3. 无序列表（- / * / +）
        const ulMatch = /^([ \t]{0,3})[-*+][ \t]+(.*)$/.exec(line);
        if (ulMatch) {
          const items = [];
          while (i < lines.length) {
            const m = /^([ \t]{0,3})[-*+][ \t]+(.*)$/.exec(lines[i]);
            if (!m) break;
            items.push(m[2]);
            i++;
          }
          elements.push(
            h("ul", {
              key: `ul-${key++}`,
              style: { margin: "4px 0", paddingLeft: 20, listStyleType: "disc" }
            }, items.map((item, idx) => h("li", { key: `li-${idx}`, style: { margin: "2px 0" } }, parseInlineMarkdown(item, attachments))))
          );
          continue;
        }

        // 4. 有序列表（1. 2. 等）
        const olMatch = /^([ \t]{0,3})\d+\.[ \t]+(.*)$/.exec(line);
        if (olMatch) {
          const items = [];
          while (i < lines.length) {
            const m = /^([ \t]{0,3})\d+\.[ \t]+(.*)$/.exec(lines[i]);
            if (!m) break;
            items.push(m[2]);
            i++;
          }
          elements.push(
            h("ol", {
              key: `ol-${key++}`,
              style: { margin: "4px 0", paddingLeft: 22, listStyleType: "decimal" }
            }, items.map((item, idx) => h("li", { key: `li-${idx}`, style: { margin: "2px 0" } }, parseInlineMarkdown(item, attachments))))
          );
          continue;
        }

        // 5. 引用块（>）
        const bqMatch = /^([ \t]{0,3})>[ \t]?(.*)$/.exec(line);
        if (bqMatch) {
          const quoteLines = [];
          while (i < lines.length) {
            const m = /^([ \t]{0,3})>[ \t]?(.*)$/.exec(lines[i]);
            if (!m) break;
            quoteLines.push(m[2]);
            i++;
          }
          elements.push(
            h("blockquote", {
              key: `bq-${key++}`,
              style: {
                borderLeft: "3px solid var(--dsw-alias-border-l2, rgba(128,128,128,.4))",
                margin: "4px 0",
                paddingLeft: 8,
                opacity: 0.85,
              }
            }, parseInlineMarkdown(quoteLines.join(" "), attachments))
          );
          continue;
        }

        // 6. 空行
        if (line.trim() === "") {
          i++;
          continue;
        }

        // 7. 段落
        const pLines = [line];
        i++;
        while (i < lines.length) {
          const next = lines[i];
          if (
            next.trim() === "" ||
            /^([ \t]*)(`{3,}|~{3,})/.test(next) ||
            /^([ \t]{0,3})#{1,6}[ \t]+/.test(next) ||
            /^([ \t]{0,3})[-*+][ \t]+/.test(next) ||
            /^([ \t]{0,3})\d+\.[ \t]+/.test(next) ||
            /^([ \t]{0,3})>[ \t]?/.test(next)
          ) {
            break;
          }
          pLines.push(next);
          i++;
        }
        elements.push(
          h("p", {
            key: `p-${key++}`,
            style: { margin: "4px 0", whiteSpace: "pre-wrap" }
          }, parseInlineMarkdown(pLines.join("\n"), attachments))
        );
      }

      return elements;
    }

    // g-270：Markdown 渲染错误边界组件，防止 MarkdownText 原语在异常内容时崩溃卸载整页
    class MarkdownErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { hasError: false };
      }
      static getDerivedStateFromError() {
        return { hasError: true };
      }
      componentDidCatch(err) {
        console.warn("[dsh-graph] MarkdownText failed, fallback to simple markdown:", err);
      }
      render() {
        if (this.state.hasError) {
          const fallbackFn = this.props.fallback || renderSimpleMarkdown;
          return fallbackFn(this.props.text, this.props.attachments);
        }
        return this.props.children;
      }
    }

    // g-270 / g-275：Markdown 模式切换按键样式（未选中项透明边框+透明底色，选中项 primary 边框+底色+加粗）
    function markdownSegStyle(active) {
      return {
        ...S.btn,
        fontSize: 11,
        padding: "1px 6px",
        background: active ? S.btn.background : "transparent",
        borderColor: active ? "var(--dsw-alias-state-business-primary, rgba(76,141,255,.55))" : "transparent",
        opacity: active ? 1 : 0.6,
        fontWeight: active ? 600 : 400,
      };
    }
    const segStyle = markdownSegStyle;

    // g-275：Markdown 视图切换控件（阅读模式 / Markdown原文），供目标描述与卡片抽屉复用
    function MarkdownViewToggle(props) {
      const {
        viewMode,
        onChange,
        className = "dg-desc-view-toggle",
        tipMarkdown = dgT("description.viewMarkdownTip"),
        tipRaw = dgT("description.viewRawTip"),
      } = props;
      return h("div", { className, style: { display: "inline-flex", gap: 4 } },
        h("button", {
          className: "dg-btn",
          style: markdownSegStyle(viewMode === "markdown"),
          title: tipMarkdown,
          onClick: () => onChange?.("markdown"),
        }, dgT("description.viewMarkdown")),
        h("button", {
          className: "dg-btn",
          style: markdownSegStyle(viewMode === "raw"),
          title: tipRaw,
          onClick: () => onChange?.("raw"),
        }, dgT("description.viewRaw"))
      );
    }

    // g-270 / g-275：Markdown 展示组件（优先 DSH 官方 MarkdownText 并传递完备 props，降级内置解析器）
    // 支持 viewMode="markdown"（默认阅读模式渲染）与 viewMode="raw"（原文态），统一容器与底纹样式
    function GoalMarkdown(props) {
      const { text, viewMode = "markdown", className = "", style = {}, attachments = null } = props;
      if (!text) return null;

      // 组装 DSH MarkdownText 必需的 labels 与 streaming 等 props（避免 Lg 在非空代码块读 copyLabel 崩溃）
      const markdownLabels = React.useMemo(() => ({
        code: {
          copyLabel: dgT("markdown.copy") || "Copy",
          copiedLabel: dgT("markdown.copied") || "Copied",
        },
        footnotes: dgT("markdown.footnotes") || "Footnotes",
      }), []);

      const isRaw = viewMode === "raw";
      // g-736：描述正文里若引用了「core 判定为可预览的图片附件」（previewable===true），
      // 走内置解析器（它能把这些 @att 引用渲染成 <img>）；DSH MarkdownText 只认 http(s)
      // 和外链，不认同源 /api/dsh-graph/attachment，会把 @att/ 原样当文字。普通文本仍走
      // MarkdownText（保留既有完整语法与交互）。
      const hasImageAttachment = !isRaw && hasDescriptionImageRef(text, attachments);
      const content = isRaw
        ? text
        : (MarkdownText && !hasImageAttachment
            ? h(MarkdownErrorBoundary, { text, attachments, fallback: renderSimpleMarkdown },
                h(MarkdownText, {
                  text,
                  streaming: false,
                  labels: markdownLabels,
                })
              )
            : renderSimpleMarkdown(text, attachments));

      const classes = ["dg-markdown-body", "dg-description-preview", className].filter(Boolean).join(" ");

      return h("div", {
        className: classes,
        style: {
          whiteSpace: isRaw ? "pre-wrap" : "normal",
          fontSize: 12,
          lineHeight: 1.6,
          overflowWrap: "anywhere",
          wordBreak: "break-word",
          color: "var(--dsw-alias-label-primary, inherit)",
          ...style,
        }
      }, content);
    }

    const MarkdownViewer = GoalMarkdown;

// >>>ESM-EXPORTS-START>>> (build script strips this block for browser bundle)
export {
  parseInlineMarkdown,
  renderSimpleMarkdown,
  MarkdownErrorBoundary,
  GoalMarkdown,
  MarkdownViewer,
  markdownSegStyle,
  segStyle,
  MarkdownViewToggle,
  computeClosedFenceMask,
  hasDescriptionImageRef,
};
// <<<ESM-EXPORTS-END<<<
