// This script has the full power of the DOM and the libraries injected by the service worker.
// It listens for a message from the service worker, performs the entire page-to-markdown
// conversion process, and sends the final result back.

// Initialize a backup of the original escape function from Turndown.
// This is critical and must be done once after the library is loaded.
TurndownService.prototype.defaultEscape = TurndownService.prototype.escape;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'get_article_content') {
    // Perform the full conversion and send the result back.
    processPageForMarkdown(request.options, request.clipSelection)
      .then(sendResponse)
      .catch(err => {
        console.error("Error processing page for markdown:", err);
        // It's better to send an error response than to hang.
        sendResponse({ error: err.toString() });
      });
    return true; // Indicates an async response.
  }
});


/**
 * The main function that orchestrates the entire conversion process in the content script.
 * @param {object} options The user's options from storage.
 * @param {boolean} clipSelection Whether to clip the current selection.
 * @returns {Promise<object>} A promise that resolves to an object containing the final markdown and imageList.
 */
async function processPageForMarkdown(options, clipSelection) {
  const article = getArticleFromDom();
  const selection = getHTMLOfSelection();

  if (clipSelection && selection) {
    article.content = selection;
  }

  // Now, perform the markdown conversion right here in the content script.
  const { markdown, imageList } = await convertArticleToMarkdown(article, options);

  return { markdown, imageList, article };
}


// =================================================================================
// ALL THE CONVERSION AND HELPER FUNCTIONS MOVED FROM THE SERVICE WORKER
// These functions require a DOM environment (for Turndown, Readability, etc.)
// =================================================================================

// This function must be called in a visible page, such as a browserAction popup
// or a content script. Calling it in a background page has no effect!
function copyToClipboard(text) {
    navigator.clipboard.writeText(text);
}

function downloadMarkdown(filename, text) {
    let datauri = `data:text/markdown;base64,${text}`;
    var link = document.createElement('a');
    link.download = filename;
    link.href = datauri;
    link.click();
}

// code taken from here: https://stackoverflow.com/a/5084044/304786
function getHTMLOfSelection() {
    var range;
    if (document.selection && document.selection.createRange) {
        range = document.selection.createRange();
        return range.htmlText;
    } else if (window.getSelection) {
        var selection = window.getSelection();
        if (selection.rangeCount > 0) {
            let content = '';
            for (let i = 0; i < selection.rangeCount; i++) {
                range = selection.getRangeAt(0);
                var clonedSelection = range.cloneContents();
                var div = document.createElement('div');
                div.appendChild(clonedSelection);
                content += div.innerHTML;
            }
            return content;
        } else {
            return '';
        }
    } else {
        return '';
    }
}

// get Readability article info from the dom of the page
function getArticleFromDom() {
  // we're in a content script, so we have access to the document
  const dom = document.cloneNode(true);

  const math = {};

  const storeMathInfo = (el, mathInfo) => {
    const randomId = crypto.randomUUID();
    el.id = randomId;
    math[randomId] = mathInfo;
  };

  dom.body
    .querySelectorAll("script[id^=MathJax-Element-]")
    ?.forEach((mathSource) => {
      const type = mathSource.attributes.type.value;
      storeMathInfo(mathSource, {
        tex: mathSource.innerText,
        inline: type ? !type.includes("mode=display") : false,
      });
    });

  dom.body.querySelectorAll("[markdownload-latex]")?.forEach((mathJax3Node) => {
    const tex = mathJax3Node.getAttribute("markdownload-latex");
    const display = mathJax3Node.getAttribute("display");
    const inline = !(display && display === "true");

    const mathNode = document.createElement(inline ? "i" : "p");
    mathNode.textContent = tex;
    mathJax3Node.parentNode.insertBefore(mathNode, mathJax3Node.nextSibling);
    mathJax3Node.parentNode.removeChild(mathJax3Node);

    storeMathInfo(mathNode, {
      tex: tex,
      inline: inline,
    });
  });

  dom.body.querySelectorAll(".katex-mathml")?.forEach((kaTeXNode) => {
    storeMathInfo(kaTeXNode, {
      tex: kaTeXNode.querySelector("annotation").textContent,
      inline: true,
    });
  });

  dom.body
    .querySelectorAll("[class*=highlight-text],[class*=highlight-source]")
    ?.forEach((codeSource) => {
      const language = codeSource.className.match(
        /highlight-(?:text|source)-([a-z0-9]+)/i
      )?.[1];
      if (codeSource.firstChild.nodeName == "PRE") {
        codeSource.firstChild.id = `code-lang-${language}`;
      }
    });

  dom.body.querySelectorAll("[class*=language-]")?.forEach((codeSource) => {
    const language = codeSource.className.match(/language-([a-z0-9]+)/)?.[1];
    codeSource.id = `code-lang-${language}`;
  });

  dom.body.querySelectorAll("pre br")?.forEach((br) => {
    // we need to keep <br> tags because they are removed by Readability.js
    br.outerHTML = "<br-keep></br-keep>";
  });

  dom.body.querySelectorAll(".codehilite > pre")?.forEach((codeSource) => {
    if (
      codeSource.firstChild.nodeName !== "CODE" &&
      !codeSource.className.includes("language")
    ) {
      codeSource.id = `code-lang-text`;
    }
  });

  dom.body.querySelectorAll("h1, h2, h3, h4, h5, h6")?.forEach((header) => {
    // Readability.js will strip out headings from the dom if certain words appear in their className
    // See: https://github.com/mozilla/readability/issues/807
    header.className = "";
    header.outerHTML = header.outerHTML;
  });

  // Prevent Readability from removing the <html> element if has a 'class' attribute
  // which matches removal criteria.
  dom.documentElement.removeAttribute("class");

  // simplify the dom into an article
  const article = new Readability(dom).parse();

  // get the base uri from the dom and attach it as important article info
  article.baseURI = document.baseURI;
  // also grab the page title
  article.pageTitle = document.title;
  // and some URL info
  const url = new URL(document.baseURI);
  article.hash = url.hash;
  article.host = url.host;
  article.origin = url.origin;
  article.hostname = url.hostname;
  article.pathname = url.pathname;
  article.port = url.port;
  article.protocol = url.protocol;
  article.search = url.search;

  // make sure the dom has a head
  if (dom.head) {
    // and the keywords, should they exist, as an array
    article.keywords = dom.head
      .querySelector('meta[name="keywords"]')
      ?.content?.split(",")
      ?.map((s) => s.trim());

    // add all meta tags, so users can do whatever they want
    dom.head
      .querySelectorAll("meta[name][content], meta[property][content]")
      ?.forEach((meta) => {
        const key = meta.getAttribute("name") || meta.getAttribute("property");
        const val = meta.getAttribute("content");
        if (key && val && !article[key]) {
          article[key] = val;
        }
      });
  }

  article.math = math;

  // return the article
  return article;
}

// function to convert an article info object into markdown
async function convertArticleToMarkdown(article, options) {
  // substitute front and backmatter templates if necessary
  if (options.includeTemplate) {
    options.frontmatter = textReplace(options.frontmatter, article, options.disallowedChars) + "\n";
    options.backmatter = "\n" + textReplace(options.backmatter, article, options.disallowedChars);
  } else {
    options.frontmatter = options.backmatter = "";
  }

  options.imagePrefix = textReplace(
    options.imagePrefix,
    article,
    options.disallowedChars
  )
    .split("/")
    .map((s) => generateValidFileName(s, options.disallowedChars))
    .join("/");

  let result = turndown(article.content, options, article);
  if (options.downloadImages && options.downloadMode == "downloadsApi") {
    // pre-download the images
    result = await preDownloadImages(result.imageList, result.markdown, options);
  }
  return result;
}

function turndown(content, options, article) {
  if (options.turndownEscape)
    TurndownService.prototype.escape = TurndownService.prototype.defaultEscape;
  else TurndownService.prototype.escape = (s) => s;

  var turndownService = new TurndownService(options);

  turndownService.use(turndownPluginGfm.gfm);

  turndownService.keep([
    "iframe",
    "sub",
    "sup",
    "u",
    "ins",
    "del",
    "small",
    "big",
  ]);

  let imageList = {};
  // add an image rule
  turndownService.addRule("images", {
    filter: function (node, tdopts) {
      // if we're looking at an img node with a src
      if (node.nodeName == "IMG" && node.getAttribute("src")) {
        // get the original src
        let src = node.getAttribute("src");
        // set the new src
        node.setAttribute("src", validateUri(src, article.baseURI));

        // if we're downloading images, there's more to do.
        if (options.downloadImages) {
          // generate a file name for the image
          let imageFilename = getImageFilename(src, options, false);
          if (!imageList[src] || imageList[src] != imageFilename) {
            // if the imageList already contains this file, add a number to differentiate
            let i = 1;
            while (Object.values(imageList).includes(imageFilename)) {
              const parts = imageFilename.split(".");
              if (i == 1) parts.splice(parts.length - 1, 0, i++);
              else parts.splice(parts.length - 2, 1, i++);
              imageFilename = parts.join(".");
            }
            // add it to the list of images to download later
            imageList[src] = imageFilename;
          }
          // check if we're doing an obsidian style link
          const obsidianLink = options.imageStyle.startsWith("obsidian");
          // figure out the (local) src of the image
          const localSrc =
            options.imageStyle === "obsidian-nofolder"
              ? // if using "nofolder" then we just need the filename, no folder
                imageFilename.substring(imageFilename.lastIndexOf("/") + 1)
              : // otherwise we may need to modify the filename to uri encode parts for a pure markdown link
                imageFilename
                  .split("/")
                  .map((s) => (obsidianLink ? s : encodeURI(s)))
                  .join("/");

          // set the new src attribute to be the local filename
          if (
            options.imageStyle != "originalSource" &&
            options.imageStyle != "base64"
          )
            node.setAttribute("src", localSrc);
          // pass the filter if we're making an obsidian link (or stripping links)
          return true;
        } else return true;
      }
      // don't pass the filter, just output a normal markdown link
      return false;
    },
    replacement: function (content, node, tdopts) {
      // if we're stripping images, output nothing
      if (options.imageStyle == "noImage") return "";
      // if this is an obsidian link, so output that
      else if (options.imageStyle.startsWith("obsidian"))
        return `![[${node.getAttribute("src")}]]`;
      // otherwise, output the normal markdown link
      else {
        var alt = cleanAttribute(node.getAttribute("alt"));
        var src = node.getAttribute("src") || "";
        var title = cleanAttribute(node.getAttribute("title"));
        var titlePart = title ? ' "' + title + '"' : "";
        if (options.imageRefStyle == "referenced") {
          var id = this.references.length + 1;
          this.references.push("[fig" + id + "]: " + src + titlePart);
          return "![" + alt + "][fig" + id + "]";
        } else return src ? '![' + alt + '](' + src + titlePart + ')' : "";
      }
    },
    references: [],
    append: function (options) {
      var references = "";
      if (this.references.length) {
        references = "\n\n" + this.references.join("\n") + "\n\n";
        this.references = []; // Reset references
      }
      return references;
    },
  });

  // add a rule for links
  turndownService.addRule("links", {
    filter: (node, tdopts) => {
      // check that this is indeed a link
      if (node.nodeName == "A" && node.getAttribute("href")) {
        // get the href
        const href = node.getAttribute("href");
        // set the new href
        node.setAttribute("href", validateUri(href, article.baseURI));
        // if we are to strip links, the filter needs to pass
        return options.linkStyle == "stripLinks";
      }
      // we're not passing the filter, just do the normal thing.
      return false;
    },
    // if the filter passes, we're stripping links, so just return the content
    replacement: (content, node, tdopts) => content,
  });

  // handle multiple lines math
  turndownService.addRule("mathjax", {
    filter(node, options) {
      return article.math.hasOwnProperty(node.id);
    },
    replacement(content, node, options) {
      const math = article.math[node.id];
      let tex = math.tex.trim().replaceAll("\xa0", "");

      if (math.inline) {
        tex = tex.replaceAll("\n", " ");
        return `$${tex}$`;
      } else return `$$\n${tex}\n$$`;
    },
  });

  function repeat(character, count) {
    return Array(count + 1).join(character);
  }

  function convertToFencedCodeBlock(node, options) {
    node.innerHTML = node.innerHTML.replaceAll("<br-keep></br-keep>", "<br>");
    const langMatch = node.id?.match(/code-lang-(.+)/);
    const language = langMatch?.length > 0 ? langMatch[1] : "";

    const code = node.innerText;

    const fenceChar = options.fence.charAt(0);
    let fenceSize = 3;
    const fenceInCodeRegex = new RegExp("^" + fenceChar + "{3,}", "gm");

    let match;
    while ((match = fenceInCodeRegex.exec(code))) {
      if (match[0].length >= fenceSize) {
        fenceSize = match[0].length + 1;
      }
    }

    const fence = repeat(fenceChar, fenceSize);

    return (
      "\n\n" +
      fence +
      language +
      "\n" +
      code.replace(/\n$/, "") +
      "\n" +
      fence +
      "\n\n"
    );
  }

  turndownService.addRule("fencedCodeBlock", {
    filter: function (node, options) {
      return (
        options.codeBlockStyle === "fenced" &&
        node.nodeName === "PRE" &&
        node.firstChild &&
        node.firstChild.nodeName === "CODE"
      );
    },
    replacement: function (content, node, options) {
      return convertToFencedCodeBlock(node.firstChild, options);
    },
  });

  // handle <pre> as code blocks
  turndownService.addRule("pre", {
    filter: (node, tdopts) => {
      return (
        node.nodeName == "PRE" &&
        (!node.firstChild || node.firstChild.nodeName != "CODE") &&
        !node.querySelector("img")
      );
    },
    replacement: (content, node, tdopts) => {
      return convertToFencedCodeBlock(node, tdopts);
    },
  });

  let markdown =
    options.frontmatter + turndownService.turndown(content) + options.backmatter;

  // strip out non-printing special characters which CodeMirror displays as a red dot
  // see: https://codemirror.net/doc/manual.html#option_specialChars
  markdown = markdown.replace(
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028\u2029\ufeff\ufff9-\ufffc]/g,
    ""
  );

  return { markdown: markdown, imageList: imageList };
}

function cleanAttribute(attribute) {
  return attribute ? attribute.replace(/(\n+\s*)+/g, "\n") : "";
}

function validateUri(href, baseURI) {
  // check if the href is a valid url
  try {
    new URL(href);
  } catch {
    // if it's not a valid url, that likely means we have to prepend the base uri
    const baseUri = new URL(baseURI);

    // if the href starts with '/', we need to go from the origin
    if (href.startsWith("/")) {
      href = baseUri.origin + href;
    }
    // otherwise we need to go from the local folder
    else {
      href = baseUri.href + (baseUri.href.endsWith("/") ? "/" : "") + href;
    }
  }
  return href;
}

function getImageFilename(src, options, prependFilePath = true) {
  const slashPos = src.lastIndexOf("/");
  const queryPos = src.indexOf("?");
  let filename = src.substring(slashPos + 1, queryPos > 0 ? queryPos : src.length);

  let imagePrefix = options.imagePrefix || "";

  if (prependFilePath && options.title.includes("/")) {
    imagePrefix =
      options.title.substring(0, options.title.lastIndexOf("/") + 1) +
      imagePrefix;
  } else if (prependFilePath) {
    imagePrefix =
      options.title + (imagePrefix.startsWith("/") ? "" : "/") + imagePrefix;
  }

  if (filename.includes(";base64,")) {
    // this is a base64 encoded image, so what are we going to do for a filename here?
    filename = "image." + filename.substring(0, filename.indexOf(";"));
  }

  let extension = filename.substring(filename.lastIndexOf("."));
  if (extension == filename) {
    // there is no extension, so we need to figure one out
    // for now, give it an 'idunno' extension and we'll process it later
    filename = filename + ".idunno";
  }

  filename = generateValidFileName(filename, options.disallowedChars);

  return imagePrefix + filename;
}

// function to replace placeholder strings with article info
function textReplace(string, article, disallowedChars = null) {
  for (const key in article) {
    if (article.hasOwnProperty(key) && key != "content") {
      let s = (article[key] || "") + "";
      if (s && disallowedChars) s = this.generateValidFileName(s, disallowedChars);

      string = string
        .replace(new RegExp("{ " + key + " }", "g"), s)
        .replace(new RegExp("{ " + key + ":lower }", "g"), s.toLowerCase())
        .replace(new RegExp("{ " + key + ":upper }", "g"), s.toUpperCase())
        .replace(new RegExp("{ " + key + ":kebab }", "g"), s.replace(/ /g, "-").toLowerCase())
        .replace(new RegExp("{ " + key + ":mixed-kebab }", "g"), s.replace(/ /g, "-"))
        .replace(new RegExp("{ " + key + ":snake }", "g"), s.replace(/ /g, "_").toLowerCase())
        .replace(new RegExp("{ " + key + ":mixed_snake }", "g"), s.replace(/ /g, "_"))
        // For Obsidian Custom Attachment Location plugin, we need to replace spaces with hyphens, but also remove any double hyphens.
        .replace(new RegExp("{ " + key + ":obsidian-cal }", "g"), s.replace(/ /g, "-").replace(/-{2,}/g, "-"))
        .replace(new RegExp("{ " + key + ":camel }", "g"), s.replace(/ ./g, (str) => str.trim().toUpperCase()).replace(/^./, (str) => str.toLowerCase()))
        .replace(new RegExp("{ " + key + ":pascal }", "g"), s.replace(/ ./g, (str) => str.trim().toUpperCase()).replace(/^./, (str) => str.toUpperCase()));
    }
  }

  // replace date formats
  const now = new Date();
  const dateRegex = /{date:(.+?)}/g;
  const matches = string.match(dateRegex);
  if (matches && matches.forEach) {
    matches.forEach((match) => {
      const format = match.substring(6, match.length - 1);
      const dateString = moment(now).format(format);
      string = string.replaceAll(match, dateString);
    });
  }

  // replace keywords
  const keywordRegex = /{keywords:?(.*)?}/g;
  const keywordMatches = string.match(keywordRegex);
  if (keywordMatches && keywordMatches.forEach) {
    keywordMatches.forEach((match) => {
      let seperator = match.substring(10, match.length - 1);
      try {
        seperator = JSON.parse(JSON.stringify(seperator).replace(/\\\\/g, "\\"));
      } catch {}
      const keywordsString = (article.keywords || []).join(seperator);
      string = string.replace(
        new RegExp(match.replace(/\\/g, "\\\\"), "g"),
        keywordsString
      );
    });
  }

  // replace anything left in curly braces
  const defaultRegex = /{(.*?)}/g;
  string = string.replace(defaultRegex, "");

  return string;
}

// function to turn the title into a valid file name
function generateValidFileName(title, disallowedChars = null) {
  if (!title) return title;
  else title = title + "";
  // remove < > : " / \ | ? *
  var illegalRe = /[ /\?<>\\:*\|":]/g;
  // and non-breaking spaces (thanks @Licat)
  var name = title
    .replace(illegalRe, "")
    .replace(new RegExp("\u00A0", "g"), " ")
    // collapse extra whitespace
    .replace(new RegExp(/\s+/, "g"), " ")
    // remove leading/trailing whitespace that can cause issues when using {pageTitle} in a download path
    .trim();

  if (disallowedChars) {
    for (let c of disallowedChars) {
      if (`[\^$.|?*+()`.includes(c)) c = `\${c}`;
      name = name.replace(new RegExp(c, "g"), "");
    }
  }

  return name;
}

async function preDownloadImages(imageList, markdown, options) {
  let newImageList = {};
  // originally, I was downloading the markdown file first, then all the images
  // however, in some cases we need to download images *first* so we can get the
  // proper file extension to put into the markdown.
  // so... here we are waiting for all the downloads and replacements to complete
  await Promise.all(
    Object.entries(imageList).map(
      ([src, filename]) =>
        new Promise((resolve, reject) => {
          // we're doing an xhr so we can get it as a blob and determine filetype
          // before the final save
          const xhr = new XMLHttpRequest();
          xhr.open("GET", src);
          xhr.responseType = "blob";
          xhr.onload = async function () {
            // here's the returned blob
            const blob = xhr.response;

            if (options.imageStyle == "base64") {
              var reader = new FileReader();
              reader.onloadend = function () {
                markdown = markdown.replaceAll(src, reader.result);
                resolve();
              };
              reader.readAsDataURL(blob);
            } else {
              let newFilename = filename;
              if (newFilename.endsWith(".idunno")) {
                // replace any unknown extension with a lookup based on mime type
                newFilename = filename.replace(
                  ".idunno",
                  "." + mimedb[blob.type]
                );

                // and replace any instances of this in the markdown
                // remember to url encode for replacement if it's not an obsidian link
                if (!options.imageStyle.startsWith("obsidian")) {
                  markdown = markdown.replaceAll(
                    filename
                      .split("/")
                      .map((s) => encodeURI(s))
                      .join("/"),
                    newFilename
                      .split("/")
                      .map((s) => encodeURI(s))
                      .join("/")
                  );
                } else {
                  markdown = markdown.replaceAll(filename, newFilename);
                }
              }

              // create a data url for the blob
              var reader = new FileReader();
              reader.onloadend = function () {
                // add this data url into the new image list
                newImageList[reader.result] = newFilename;
                // resolve this promise now
                resolve();
              };
              reader.readAsDataURL(blob);
            }
          };
          xhr.onerror = function () {
            reject("A network error occurred attempting to download " + src);
          };
          xhr.send();
        })
    )
  );

  return { imageList: newImageList, markdown: markdown };
}