// 沿线剖面渲染模块：只在图册点击「查看沿线剖面」时单独下载。
// 保持独立文件是为了真实网络中断后可以用新的查询串重新加载。
const segments = [['北坡', 116, 238], ['山脊', 238, 351], ['东谷', 351, 127]];

export function renderProfile(container) {
  const list = document.createElement('ol');
  list.className = 'profile-list';
  list.setAttribute('data-testid', 'profile-list');
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li');
    row.className = 'profile-row';
    row.setAttribute('data-segment', name);
    row.textContent = `${name}：${start} 至 ${finish} 米`;
    list.append(row);
  }
  container.replaceChildren(list);
  return segments.length;
}
