(function () {
  "use strict";

  const input = document.getElementById("doc-search");
  const results = document.getElementById("search-results");
  if (!input || !results) return;

  let index = [];
  let loadError = false;
  let loaded = false;
  let activeIndex = -1;

  function makeHighlightedText(value, query) {
    const fragment = document.createDocumentFragment();
    const terms = window.SSDiskDBSearch.tokens(query).filter(term => term.length > 1);
    if (!terms.length) {
      fragment.append(document.createTextNode(value));
      return fragment;
    }
    const pattern = new RegExp(`(${terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
    let offset = 0;
    for (const match of value.matchAll(pattern)) {
      if (match.index > offset) fragment.append(document.createTextNode(value.slice(offset, match.index)));
      const mark = document.createElement("mark");
      mark.textContent = match[0];
      fragment.append(mark);
      offset = match.index + match[0].length;
    }
    if (offset < value.length) fragment.append(document.createTextNode(value.slice(offset)));
    return fragment;
  }

  function render() {
    const query = input.value.trim();
    const normalized = window.SSDiskDBSearch.normalize(query);
    results.replaceChildren();
    activeIndex = -1;
    results.hidden = !query;
    input.setAttribute("aria-expanded", String(!results.hidden));
    if (!query) return;

    if (loadError) {
      const message = document.createElement("p");
      message.textContent = "Search is temporarily unavailable because the documentation index could not be loaded.";
      results.append(message);
      return;
    }
    if (!loaded) {
      const loading = document.createElement("p");
      loading.textContent = "Loading documentation search…";
      results.append(loading);
      return;
    }

    const matches = window.SSDiskDBSearch.searchDocuments(index, normalized, 8);
    if (!matches.length) {
      const empty = document.createElement("p");
      empty.textContent = "No matching pages. Try a feature name, API method, or question.";
      results.append(empty);
      return;
    }

    const list = document.createElement("ul");
    list.setAttribute("role", "listbox");
    list.className = "search-result-list";
    for (const match of matches) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = match.url;
      link.setAttribute("role", "option");
      link.tabIndex = -1;
      const title = document.createElement("strong");
      title.append(makeHighlightedText(match.title, query));
      const category = document.createElement("span");
      category.className = "search-category";
      category.textContent = match.category;
      const excerpt = document.createElement("small");
      excerpt.textContent = match.excerpt || match.description;
      link.append(title, category, excerpt);
      item.append(link);
      list.append(item);
    }
    results.append(list);
  }

  function focusResult(nextIndex) {
    const links = Array.from(results.querySelectorAll("a[role=option]"));
    if (!links.length) return;
    activeIndex = (nextIndex + links.length) % links.length;
    links.forEach((link, index) => {
      link.setAttribute("aria-selected", String(index === activeIndex));
      if (index === activeIndex) link.focus();
    });
  }

  input.addEventListener("input", render);
  input.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" && !results.hidden) {
      event.preventDefault();
      focusResult(activeIndex + 1);
    } else if (event.key === "ArrowUp" && !results.hidden) {
      event.preventDefault();
      focusResult(activeIndex <= 0 ? results.querySelectorAll("a[role=option]").length - 1 : activeIndex - 1);
    } else if (event.key === "Enter" && !results.hidden) {
      const firstResult = results.querySelector("a[role=option]");
      if (firstResult) {
        event.preventDefault();
        firstResult.click();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      input.value = "";
      render();
    }
  });
  results.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusResult(activeIndex + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Escape") {
      input.value = "";
      render();
      input.focus();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      input.focus();
    } else if (event.key === "Escape" && document.activeElement !== input && !results.hidden) {
      input.value = "";
      render();
    }
  });
  document.addEventListener("click", event => {
    if (!results.contains(event.target) && event.target !== input) {
      results.hidden = true;
      input.setAttribute("aria-expanded", "false");
    }
  });

  fetch("/search-index.json")
    .then(response => {
      if (!response.ok) throw new Error(`Search index request failed (${response.status})`);
      return response.json();
    })
    .then(data => {
      if (!Array.isArray(data)) throw new TypeError("Search index must be an array");
      index = data;
      loaded = true;
      render();
    })
    .catch(error => {
      console.error("Could not load SSDiskDB documentation search index:", error);
      loadError = true;
      render();
    });
})();
