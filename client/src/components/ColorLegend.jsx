import React from 'react';

const LEGEND_ITEMS = [
  { level: 1, label: '已掌握', bgClass: 'bg-gray-300 dark:bg-gray-600', fgClass: 'text-gray-500', desc: '已掌握' },
  { level: 3, label: '基本认识', bgClass: 'bg-cyan-200 dark:bg-cyan-800', fgClass: 'text-cyan-600', desc: '确认过' },
  { level: 5, label: '有些陌生', bgClass: 'bg-amber-200 dark:bg-amber-700', fgClass: 'text-amber-600', desc: '确认过' },
  { level: 7, label: '比较陌生', bgClass: 'bg-violet-200 dark:bg-violet-700', fgClass: 'text-violet-600', desc: '确认过' },
  { level: 9, label: '完全不认识', bgClass: 'bg-rose-200 dark:bg-rose-800', fgClass: 'text-rose-600', desc: '确认过' },
];

export default function ColorLegend() {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-3">
      <h4 className="text-sm font-semibold mb-2 text-gray-700 dark:text-gray-300">颜色图例</h4>
      <div className="space-y-1.5">
        {LEGEND_ITEMS.map((item) => (
          <div key={item.level} className="flex items-center gap-2 text-xs">
            <span className={`inline-block w-6 h-4 rounded ${item.bgClass}`} />
            <span className="text-gray-600 dark:text-gray-400">{item.label}</span>
          </div>
        ))}
      </div>
      <div className="mt-3 pt-2 border-t border-gray-200 dark:border-gray-600 text-xs text-gray-500 dark:text-gray-400">
        <p className="mb-1">背景色 = 系统计算</p>
        <p>前景色 = 用户已确认</p>
      </div>
    </div>
  );
}
