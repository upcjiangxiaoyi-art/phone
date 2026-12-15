import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPhoneBlock, findPhoneBlocks, isModelError, parseLines, parseReply, rerollPlan, withoutReply, appendLines, relationAt, RELATION_MARKS } from '../src/parser.js';
import { blockImages, imageTarget, writeImage } from '../src/image-slots.js';
import { bookPrompt, displayName, mendBook, mergeInto, realName, setNick } from '../src/names.js';
import { buildMessages } from '../src/prompt.js';
import { buildImagePrompt } from '../src/images.js';
import { threadKey } from '../src/threads.js';
import { panelKey } from '../src/runtime.js';
import { phoneBook, saveScopeContacts, flushLooks, lookScope } from '../src/looks.js';

const dm = (contact, ...lines) => buildPhoneBlock({ app:'微信', contact, lines });
const main = '严晋';
const alt = '蹦跳贵公子';
const book = [
    {name: main, person: main, tone: '工作号', remark: '严经理'},
    {name: alt, person: main, tone: '叫姐姐', myHandle: '清柳', face: '斯长留', nick: '小鹿', remark: '弟弟'},
];
function setup(t, mes) {
    const data = { contacts: structuredClone(book), looks: [{ name: main, look: '黑框眼镜' }, { name:'斯长留', look:'长发纹身' }] };
    const ctx = { chat:[{ mes }], name1:'衣翩翩', name2:main, characterId:0, extensionSettings:{},
        characters:[{ name:main, avatar:'boss.png', data:{ extensions:{ interactive_phone:data } } }],
        substituteParams:s=>s, getWorldInfoPrompt:async scan=>{ ctx.scan=scan.join(''); return {}; },
        writeExtensionField:async (i,k,v)=>{ ctx.characters[i].data.extensions[k]=v; },
    };
    globalThis.SillyTavern={ getContext:()=>ctx };
    t.after(()=>{delete globalThis.SillyTavern;});
    return ctx;
}
test('双号身份、历史、草稿、改名和自动清理互不串号',async t=>{
    const a=dm(main,'我：公司秘密','严晋：开会');
    const b=dm(alt,'我：上号吗');
    setup(t,a+b);
    const [first,second]=findPhoneBlocks(a+b);
    assert.notEqual(threadKey(first),threadKey(second));
    assert.notEqual(panelKey(first,0,'我'),panelKey(second,0,'我'));
    const contacts=phoneBook().book;
    setNick(contacts[1],'新名字');
    saveScopeContacts(lookScope(),contacts);
    await flushLooks();
    const saved=phoneBook().book;
    assert.equal(realName(saved,'小鹿'),alt);
    assert.equal(displayName(alt,{book:saved,own:false}),'新名字');
    assert.equal(displayName(main,{book:saved}),'严经理');
    assert.equal(saved[1].face,'斯长留');
    assert.throws(()=>mergeInto(saved,main,alt));
    assert.equal(mendBook([{...saved[0],nick:alt},saved[1]]).list.length,2);
    const result=await buildMessages(0,1);
    assert.deepEqual(result.allowedSenders,[alt]);
    const prompt=result.messages.map(m=>m.content).join('');
    assert.match(prompt,/叫姐姐/);
    assert.match(prompt,/清柳/);
    assert.match(prompt,/开会/);
    assert.doesNotMatch(prompt,/公司秘密|严经理|弟弟/);
    assert.equal(bookPrompt([]),'');
    assert.match(bookPrompt(book),/蹦跳贵公子 属于 严晋/);
});
test('同群两个号都能独立发言，不附带其他私聊',async t=>{
    setup(t,dm(main,'严晋：秘密')+buildPhoneBlock({app:'微信',contact:'群',members:[main,alt],lines:['我：大家好']}));
    const result=await buildMessages(0,1);
    assert.deepEqual(result.allowedSenders,[main,alt]);
    assert.doesNotMatch(JSON.stringify(result.messages),/秘密/);
    assert.equal(parseReply('严晋：开会\n蹦跳贵公子：收到',result).lines.length,2);
});
test('小号自拍可以借用其他人物，普通账号仍走本人锚点',t=>{
    setup(t,'');
    assert.match(buildImagePrompt('自拍',main).prompt,/黑框眼镜/);
    const prompt=buildImagePrompt('蹦跳贵公子的自拍',alt).prompt;
    assert.match(prompt,/长发纹身/);
    assert.doesNotMatch(prompt,/黑框眼镜/);
});
test('小号的好友关系与大号分开，显式 account 标签同样识别',()=>{
    const a=dm(main,RELATION_MARKS.myBlock);
    const b=dm(main,'蹦跳贵公子：你好').replace('contact=', 'account="蹦跳贵公子" contact=');
    assert.equal(findPhoneBlocks(b)[0].contact,alt);
    const opts={app:'微信',userName:'我'};
    assert.equal(relationAt([{mes:a+b}],0,{...opts,contact:main}).view,'blocked');
    assert.equal(relationAt([{mes:a+b}],0,{...opts,contact:alt}).view,'normal');
});
test('重 Roll 临时上下文不改正文，替换只碰目标块，拒绝过期回写',async t=>{
    const err='I encountered an error doing what you asked. Could you try again?';
    const old='正文'+dm(main,'我：开会吗')+dm(alt,'我：好','蹦跳贵公子：'+err,'蹦跳贵公子：乱码')+'<status>状态</status>';
    const ctx=setup(t,old);
    const plan=rerollPlan(old,1,ctx.name1);
    assert.equal(plan.count,2);
    const temp=withoutReply(old,1,plan);
    const result=await buildMessages(0,1,temp);
    assert.doesNotMatch(JSON.stringify(result.messages)+ctx.scan,/乱码|encountered/);
    assert.equal(ctx.chat[0].mes,old);
    const live=old+'<draw>提示词</draw>';
    const next=appendLines(withoutReply(live,1,plan),1,['蹦跳贵公子：好的姐姐']);
    assert.equal(next,old.replace('蹦跳贵公子：'+err+'\n蹦跳贵公子：乱码','蹦跳贵公子：好的姐姐')+'<draw>提示词</draw>');
    assert.equal(withoutReply(old.replace('乱码','已编辑'),1,plan),null);
    assert.ok(isModelError(err));
    assert.ok(isModelError("I'm having a hard time fulfilling your request. Can I help you with something else instead?"));
    assert.ok(!isModelError('Could you try again?'));
    assert.equal(rerollPlan(dm(main,'我：还没回'),0,ctx.name1),null);
    assert.equal(rerollPlan(dm(main,'严晋：[转账：10]'),0,ctx.name1),null);
});
test('文中多个同名表情包、末尾配图逆序回填，保留原行和文字',()=>{
    const m={mes:dm(alt,'蹦跳贵公子：好[表情包：眨眼]呀[表情包：眨眼]','蹦跳贵公子：[图片：键盘]')};
    const before=m.mes;
    const refs=['眨眼','眨眼','键盘'].map((desc,i)=>imageTarget(m,0,desc,i));
    for (const i of [1,2,0]) m.mes=writeImage(m,refs[i],'/user/images/'+i+'.png');
    const block=findPhoneBlocks(m.mes)[0];
    assert.deepEqual(blockImages(block).map(i=>i.url),[0,1,2].map(i=>'/user/images/'+i+'.png'));
    assert.equal(parseLines(block.body).length,2);
    assert.equal(m.mes.replaceAll(/\(\/user\/images\/\d\.png\)/g,''),before);
});
test('副 AI 对话里的表情包不接收模型编造的网址',()=>{
    for(const text of ['好[表情包：眨眼](https://bad.example/x.png)','[表情包：眨眼][表情包：抱抱]','好【表情：眨眼】呀']){
        const line=parseReply(text,{contact:alt,allowedSenders:[alt]}).lines[0];
        assert.ok(line.inline?.length);
        assert.doesNotMatch(line.text,/https/);
    }
});
