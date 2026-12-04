from table_text import readable_tables


def test_merged_table_preserves_context_and_decodes_source_symbols():
    table = """<table><tr><th></th><th>直播</th><th>商品</th></tr>
    <tr><td rowspan="2">限制</td><td>≥5</td><td>&lt;10</td></tr>
    <tr><td colspan="2">周一<br>生效</td></tr></table>"""
    value = readable_tables("原文" + table + "备注")
    assert "【表格行】限制 | 直播：≥5 | 商品：<10" in value
    assert "【表格行】限制 | 直播、商品：周一 生效" in value
    assert value.startswith("原文") and value.endswith("备注")


def test_caption_and_two_level_headers_retain_original_words():
    table = """<table><tr><td colspan="2">季度规则</td></tr>
    <tr><td>类型</td><td>期限</td></tr><tr><td>复核</td><td>两天</td></tr></table>"""
    assert "季度规则\n类型 | 期限\n【表格行】类型：复核 | 期限：两天" in readable_tables(table)


def test_multilevel_headers_remain_attached_to_each_distinct_threshold():
    table = """<table><tr><th rowspan="2">等级</th><th rowspan="2">分数</th><th colspan="2">处理</th></tr>
    <tr><th>暂缓</th><th>复查</th></tr>
    <tr><td rowspan="2">优先</td><td>8分</td><td>3日</td><td>4日</td></tr>
    <tr><td>12分</td><td>5日</td><td>7日</td></tr></table>"""
    rows = [row for row in readable_tables(table).splitlines() if row.startswith("【表格行】")]
    assert rows == ["【表格行】等级：优先 | 分数：8分 | 处理·暂缓：3日 | 处理·复查：4日",
                    "【表格行】等级：优先 | 分数：12分 | 处理·暂缓：5日 | 处理·复查：7日"]
