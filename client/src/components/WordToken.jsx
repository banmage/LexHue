import React, { useCallback } from 'react';

// 背景色配色方案（用户未确认的词）
const BACKGROUND_COLORS = {
  1: '',                              // 已掌握，无样式
  3: 'bg-cyan-200 dark:bg-cyan-800',    // 青色 - 简单
  5: 'bg-amber-200 dark:bg-amber-700',  // 琥珀色 - 较难
  7: 'bg-violet-200 dark:bg-violet-700', // 紫罗兰色 - 难
  9: 'bg-rose-200 dark:bg-rose-800 underline decoration-rose-500 decoration-wavy', // 玫瑰色 - 极难
};

// 前景色配色方案（用户已确认的词）
const FOREGROUND_COLORS = {
  1: 'text-gray-600 dark:text-gray-400',  // 已掌握
  3: 'text-cyan-600 dark:text-cyan-400',     // 青色
  5: 'text-amber-600 dark:text-amber-400',   // 琥珀色
  7: 'text-violet-600 dark:text-violet-400', // 紫罗兰色
  9: 'text-rose-600 dark:text-rose-400 underline decoration-rose-500 decoration-wavy', // 玫瑰色
};

const WordToken = React.memo(function WordToken({ token, hasAnnotation, onClick, isConfirmed }) {
  const handleClick = useCallback((e) => {
    e.stopPropagation();
    onClick && onClick(token);
  }, [token, onClick]);

  // OOV单词：word_id为null表示系统计算时未在词典中找到（真正不在词典中）
  const isOOV = token.word_id == null;

  // 根据是否已确认选择前景色或背景色
  const colorClass = isConfirmed
    ? (FOREGROUND_COLORS[token.strangeness] || '')
    : (BACKGROUND_COLORS[token.strangeness] || '');
  const isWord = token.is_word !== false;

  if (!isWord) {
    return <span>{token.text}</span>;
  }

  // OOV单词特殊样式：斜体 + 粗体 + 更大字号 + 黄色高亮
  const oovClass = isOOV ? 'italic font-bold text-xl dark:text-yellow-400' : '';

  return (
    <span
      className={`cursor-pointer rounded-sm px-0.5 py-0.5 transition-colors hover:opacity-80 ${colorClass} ${
        hasAnnotation ? 'border-b-2 border-blue-500' : ''
      } ${oovClass}`}
      onClick={handleClick}
      title={isOOV ? '⚠️ 词典中不存在，点击添加' : (token.lemma || token.text)}
    >
      {token.text}
    </span>
  );
});

export default WordToken;
