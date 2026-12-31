import { expect, test, vi } from 'vitest';
import { collectChatStream, withAiService, TEST_USER, SECOND_USER, ADMIN_USER } from './test-helpers.ts';
import { readBackground, saveBackground } from './context-references.ts';
import { projectMessage, projectTitle } from '@shared/ai/projection.ts';

const user = TEST_USER.id;
const mock = { models:['model'], chatText:'可见的回答' };

test('完整和部分研究报告均不能通过聊天重新生成', async () => {
    await withAiService({mock}, async ({service, store}) => {
        const {conversationId, messageId} = (await collectChatStream(service.streamChat(user, {message:'提问'}))).meta!;
        for (const status of ['interrupted', 'complete']) {
            await store.nativeTransaction(db => db.prepare('UPDATE ai_messages SET status=?,parts_json=? WHERE id=?')
                .run(status, JSON.stringify([{type:'research-report', taskId:'research', title:'研究', evidenceCount:1}]), messageId));
            await expect(collectChatStream(service.streamChat(user, {conversationId, regenerateMessageId:messageId, message:''})))
                .rejects.toMatchObject({statusCode:409, message:expect.stringContaining('研究报告')});
        }
    });
});
const quoted = '<referenced_notes>\n[引用笔记 1] 报价\n不能命中的编号 P5529\n</referenced_notes>\n\n费用是多少？';

test('只投影旧协议后的问题，不把不确定片段、隐藏推理和系统消息当作历史正文',()=>{
    expect(projectMessage('user',quoted)).toBe('费用是多少？');
    expect(projectTitle(quoted.slice(0,30),false,'费用是多少？')).toBe('费用是多少？');
    expect(projectTitle(quoted.slice(0,30),true,'费用是多少？')).toBe(quoted.slice(0,30));
    expect(projectMessage('user',quoted.split('</')[0])).toBe('');
    expect(projectMessage('user','讨论 <referenced_notes> 的协议')).toBe('讨论 <referenced_notes> 的协议');
    expect(projectMessage('assistant','<think>推理</think>保留<tool_call>隐藏</tool_call>')).toBe('保留');
    expect(projectMessage('system','system secret')).toBe('');
    expect(projectMessage('assistant','前<THINK a="1">外<think>内</think>秘密</THINK>后')).toBe('前后');
    expect(projectMessage('assistant','前<tool_result><reasoning>内</reasoning>未闭合')).toBe('前');
    expect(projectMessage('assistant','<think>外<think>内</think>秘密')).toBe('');
});

test('失效、空白或指向旁支的活动叶只回退至主线，显式旁支锚点仍可读', async () => {
    await withAiService({mock}, async ({service, store}) => {
        const first = (await collectChatStream(service.streamChat(user, {message:'主线提问'}))).meta!;
        const id = first.conversationId;
        const side = (await collectChatStream(service.streamChat(user, {
            conversationId:id, parentMessageId:first.messageId, sideThreadId:crypto.randomUUID(),
            expectedBranchRevision:1, message:'仅在旁支',
        }))).meta!;
        await store.nativeTransaction(db => db.prepare(
            'UPDATE ai_messages SET content=?,projection=NULL WHERE id=?',
        ).run('<think>外<think>内</think>秘密</think>主线回答', first.messageId));
        for (const leaf of ['missing', null, side.messageId]) {
            await store.nativeTransaction(db => db.prepare(
                'UPDATE ai_conversations SET active_leaf_message_id=? WHERE id=?',
            ).run(leaf, id));
            const window = await service.getConversation(user,id,{limit:1});
            expect(window.messages.filter(m=>!m.unloaded).map(m=>m.id)).toEqual([first.messageId]);
            const md = await service.exportConversation(user,id,'markdown');
            expect(md.content).toContain('主线回答');
            expect(md.content).not.toMatch(/旁支|秘密/);
        }
        const sideWindow = await service.getConversation(user,id,{limit:1, anchor:side.messageId});
        expect(sideWindow.messages.find(m=>m.id===side.messageId)?.content).toBe('可见的回答');
        expect(await service.conversations.searchConversationMessages(user,id,'秘密')).toEqual([]);
        const json = await service.exportConversation(user,id,'json');
        expect(json.content).toContain('仅在旁支');
        expect(json.content).not.toContain('秘密');
    });
});

test('窗口 A→B→A 不能被旧流覆盖；旧结果仍位于提交时的父节点，过期选叶和跨会话选叶被拒绝',async()=>{
    await withAiService({mock},async({service})=>{
        const first=(await collectChatStream(service.streamChat(user,{message:'初始问题'}))).meta!;
        const cid=first.conversationId;
        const other=(await collectChatStream(service.streamChat(user,{message:'另一个对话'}))).meta!;
        const start=await service.getConversation(user,cid);
        const preview = {
            conversationId: cid, message: '沿原问题提问', parentMessageId: first.userMessageId,
            expectedActiveLeafMessageId: first.messageId, expectedBranchRevision: 1, expectedRevision: 0,
        };
        await service.chat.preview(user, preview);
        for (const owner of [SECOND_USER, ADMIN_USER])
            await expect(service.chat.preview(owner.id, preview)).rejects.toMatchObject({statusCode:404});
        await expect(service.chat.preview(user, {...preview, parentMessageId:other.messageId})).rejects.toMatchObject({statusCode:404});
        for (const changed of [
            {expectedActiveLeafMessageId:null}, {expectedBranchRevision:2}, {expectedRevision:1},
            {expectedBranchRevision:undefined}, {expectedRevision:undefined}, {expectedActiveLeafMessageId:undefined},
            {context:{references:[{type:'conversation' as const,id:cid}]}},
            {context:{mode:'strict' as const}},
        ]) await expect(service.chat.preview(user, {...preview,...changed})).rejects.toMatchObject({statusCode:409});
        const stream=service.streamChat(user,{conversationId:cid,message:'在途请求',expectedBranchRevision:1,expectedActiveLeafMessageId:first.messageId});
        const meta=(await stream.next()).value!.data as typeof first;
        await expect(service.chat.preview(user, {...preview,parentMessageId:meta.messageId})).rejects.toMatchObject({statusCode:409});
        const window = await service.getConversation(user, cid, {limit:1});
        expect(window.messages.find(m => m.id === meta.userMessageId)).toMatchObject({content:'在途请求'});
        expect(window.messages.find(m => m.id === meta.messageId)).toMatchObject({status:'streaming'});
        expect(window.messages.find(m => m.id === meta.messageId)?.unloaded).not.toBe(true);
        await service.updateConversation(user,cid,{activeLeafMessageId:first.userMessageId,expectedBranchRevision:1});
        await service.updateConversation(user,cid,{activeLeafMessageId:first.messageId,expectedBranchRevision:2});
        const result=await collectChatStream(stream);
        expect(result.done).toMatchObject({advanced:false,branchRevision:3,activeLeafMessageId:first.messageId});
        await expect(service.chat.preview(user, preview)).rejects.toMatchObject({statusCode:409});
        const current=await service.getConversation(user,cid);
        expect(start.conversation.branchRevision).toBe(1);
        expect(current.messages.find(m=>m.id===meta.userMessageId)?.parentMessageId).toBe(first.messageId);
        expect(current.messages.find(m=>m.id===meta.messageId)).toMatchObject({parentMessageId:meta.userMessageId,status:'complete'});
        await expect(service.updateConversation(user,cid,{activeLeafMessageId:meta.messageId,expectedBranchRevision:1})).rejects.toMatchObject({statusCode:409});
        await expect(service.updateConversation(user,cid,{activeLeafMessageId:other.messageId,expectedBranchRevision:3})).rejects.toMatchObject({statusCode:404});
        for(const owner of [SECOND_USER,ADMIN_USER]) await expect(service.getConversation(owner.id,cid)).rejects.toMatchObject({statusCode:404});
    });
});

test('预演后另一窗口保存摘要，过期切换不改变摘要或活动分支，重新核对后才可切换', async () => {
    await withAiService({mock}, async ({service, store}) => {
        const {conversationId, messageId, userMessageId} = (await collectChatStream(
            service.streamChat(user, {message:'准备摘要'}),
        )).meta!;
        const request = {
            conversationId, message:'续问', parentMessageId:userMessageId, expectedActiveLeafMessageId:messageId,
            expectedRevision:0, expectedBranchRevision:1,
        };
        await service.chat.preview(user, request);
        const saved = await store.nativeTransaction(db => saveBackground(db, user, conversationId, {
            expectedRevision:0, expectedBranchRevision:1, summary:{text:'新阶段摘要', throughId:messageId},
        }, Date.now()));
        const before = (await service.getConversation(user, conversationId)).conversation;
        const patch = {activeLeafMessageId:userMessageId, expectedBranchRevision:1, expectedRevision:0};
        await expect(service.updateConversation(user, conversationId, patch)).rejects.toMatchObject({statusCode:409});
        expect((await service.getConversation(user, conversationId)).conversation).toEqual(before);
        expect(await store.nativeTransaction(db => readBackground(db, user, conversationId, Date.now()))).toEqual(saved);
        await service.chat.preview(user, {...request, expectedRevision:saved.revision});
        const switched = await service.updateConversation(user, conversationId, {...patch, expectedRevision:saved.revision});
        expect(switched).toMatchObject({activeLeafMessageId:userMessageId, branchRevision:2, revision:saved.revision});
        expect(await store.nativeTransaction(db => readBackground(db, user, conversationId, Date.now()))).toMatchObject({summary:null});
    });
});

test('预演解析接收方期间另一窗口先行切换，不返回旧预演，也不覆盖新分支', async () => {
    await withAiService({mock}, async ({service}) => {
        const {conversationId, messageId, userMessageId} = (await collectChatStream(
            service.streamChat(user, {message:'准备分支'}),
        )).meta!;
        const defaults = await service.providers.loadUserAiDefaults(user);
        const lookup = vi.spyOn(service.providers, 'loadUserAiDefaults').mockImplementationOnce(async () => {
            await service.updateConversation(user, conversationId, {
                activeLeafMessageId:null, expectedBranchRevision:1,
            });
            return defaults;
        });
        try {
            await expect(service.chat.preview(user, {
                conversationId, message:'确认目标', parentMessageId:userMessageId, expectedRevision:0,
                expectedActiveLeafMessageId:messageId, expectedBranchRevision:1,
            })).rejects.toMatchObject({statusCode:409});
            expect((await service.getConversation(user,conversationId)).conversation)
                .toMatchObject({activeLeafMessageId:null, branchRevision:2});
        } finally {
            lookup.mockRestore();
        }
    });
});
test('预演后有任务进入会话时不切换、清摘要或关闭，终态才允许操作', async () => {
    await withAiService({mock}, async ({service, store}) => {
        const { conversationId, messageId, userMessageId } = (await collectChatStream(service.streamChat(user,{message:'准备研究'}))).meta!;
        const saved = await store.nativeTransaction(db => saveBackground(db, user, conversationId, {
            expectedRevision:0, expectedBranchRevision:1, summary:{text:'已审核的阶段总结', throughId:messageId},
        }, Date.now()));
        const preview = {
            conversationId, message:'续写', parentMessageId:userMessageId, expectedActiveLeafMessageId:messageId,
            expectedBranchRevision:1, expectedRevision:saved.revision,
        };
        const patch = { activeLeafMessageId:userMessageId, expectedBranchRevision:1, expectedRevision:saved.revision };
        for (const [kind, status] of [['research','queued'],['image-generation','running'],['chat','running'],['chat','cancel_requested']]) {
            await service.chat.preview(user, preview);
            const taskId = kind + '-' + status;
            await store.nativeTransaction(db => db.prepare(
                `INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,provider_id,model_id,conversation_id,budget_json,confirmed,status,created_at,updated_at)
                 VALUES(?,?,?,?,'{}','p','m',?,'{}',1,?,1,1)`,
            ).run(taskId, user, taskId, kind, conversationId, status));
            await expect(service.updateConversation(user, conversationId, patch)).rejects.toMatchObject({ statusCode:409 });
            expect((await service.getConversation(user, conversationId)).conversation)
                .toMatchObject({ activeLeafMessageId:messageId, branchRevision:1, revision:saved.revision });
            expect(await store.nativeTransaction(db => readBackground(db, user, conversationId, Date.now()))).toEqual(saved);
            await expect(service.chat.preview(user, preview)).rejects.toMatchObject({ statusCode:409 });
            expect(await service.updateConversation(user, conversationId, {closed:true, favorite:true}))
                .toMatchObject({closedAt:null, favoriteAt:expect.any(Number)});
            await store.nativeTransaction(db => db.prepare("UPDATE ai_tasks SET status='cancelled' WHERE id=?").run(taskId));
        }
        await service.chat.preview(user, preview);
        await expect(service.updateConversation(user, conversationId, patch))
            .resolves.toMatchObject({ activeLeafMessageId:userMessageId, branchRevision:2 });
        expect((await service.updateConversation(user, conversationId, {closed:true})).closedAt).not.toBeNull();
    });
});

test('普通转临时需要确认和修订、同事务清长期关系；保存后迟到的旧租约不删除对话',async()=>{
    await withAiService({mock},async({service})=>{
        const first=(await collectChatStream(service.streamChat(user,{message:'旅行预算'}))).meta!;
        const id=first.conversationId;
        await service.updateConversation(user,id,{favorite:true,pinned:true,closed:true,archived:true});
        await expect(service.updateConversation(user,id,{historyEnabled:false,expectedRevision:0})).rejects.toMatchObject({statusCode:409});
        await expect(service.updateConversation(user,id,{historyEnabled:false,confirmTemporary:true,expectedRevision:4})).rejects.toMatchObject({statusCode:409});
        const temporary=await service.updateConversation(user,id,{historyEnabled:false,confirmTemporary:true,expectedRevision:0});
        expect(temporary).toMatchObject({revision:1,historyEnabled:false,pinnedAt:null,closedAt:null,archivedAt:null,favoriteAt:null,spaceId:null});
        expect(await service.listConversations(user)).toEqual([]);
        await service.updateConversation(user,id,{historyEnabled:true,expectedRevision:1});
        await expect(service.purgeTemporaryConversation(user,id,temporary.temporaryLease!.id)).rejects.toMatchObject({statusCode:404});
        expect((await service.listConversations(user))[0]).toMatchObject({id,revision:2,favoriteAt:null});
    });
});

test('目标预演不能延长临时会话租约，过期后不再返回清单', async () => {
    let now = Date.now();
    await withAiService({mock, now:() => now}, async ({service}) => {
        const first = (await collectChatStream(service.streamChat(user, {
            message:'临时消息', historyEnabled:false,
        }))).meta!;
        const request = {
            conversationId:first.conversationId, parentMessageId:first.userMessageId,
            expectedRevision:0, expectedBranchRevision:1, expectedActiveLeafMessageId:first.messageId,
            historyEnabled:false, message:'临时续写',
        };
        await expect(service.chat.preview(user, request)).resolves.toMatchObject({problems:[]});
        now = first.temporaryLease!.expiresAt;
        await expect(service.chat.preview(user, request)).rejects.toMatchObject({statusCode:404});
    });
});
test('旁支和取消不抢活动叶；可丢弃完整旁支但不删除原消息',async()=>{
    await withAiService({mock},async({service})=>{
        const first=(await collectChatStream(service.streamChat(user,{message:'主问题'}))).meta!;
        const conversationId=first.conversationId;
        const sideThreadId=crypto.randomUUID();
        const side=await collectChatStream(service.streamChat(user,{conversationId,sideThreadId,parentMessageId:first.messageId,message:'换个角度',expectedBranchRevision:1}));
        expect(side.done).toMatchObject({advanced:false,activeLeafMessageId:first.messageId});
        const request = { conversationId, parentMessageId:side.meta!.messageId, message:'续写',
            expectedRevision:0, expectedBranchRevision:1, expectedActiveLeafMessageId:first.messageId };
        await expect(service.chat.preview(user, request)).rejects.toMatchObject({statusCode:409});
        await expect(service.chat.preview(user, {...request, sideThreadId})).resolves.toMatchObject({problems:[]});
        const abort=new AbortController();
        const stream=service.streamChat(user,{conversationId,message:'取消'},abort.signal);
        await stream.next(); abort.abort(); await collectChatStream(stream);
        await service.conversations.discardSideThread(user,conversationId,sideThreadId);
        const current=await service.getConversation(user,conversationId);
        expect(current.conversation).toMatchObject({activeLeafMessageId:first.messageId,branchRevision:1});
        expect(current.messages.map(m=>m.content)).toEqual(['主问题','可见的回答','取消']);
    });
});

test("原始正文与安全投影不同或投影为空时，分段读取和导出均尊重持久值", async () => {
    await withAiService({mock}, async ({service, store}) => {
        const turn = (await collectChatStream(service.streamChat(user, {message:'初始问题'}))).meta!;
        const id = turn.conversationId;
        await store.nativeTransaction(db => {
            const update = db.prepare('UPDATE ai_messages SET content=?,projection=? WHERE id=?');
            update.run('敏感原文', '预算 first', turn.userMessageId);
            update.run('敏感回答', '', turn.messageId);
        });
        const window = await service.getConversation(user, id, {limit:2});
        expect(window.messages.map(m => m.projection)).toEqual(['预算 first', '']);
        for (const format of ['markdown', 'json'] as const) {
            const output = await service.exportConversation(user, id, format);
            expect(output.content).toContain('预算 first');
            expect(output.content).not.toMatch(/敏感|"projection"/);
        }
    });
});

test("JSON 导出保留 research-report 摘要 part", async () => {
    await withAiService({ mock }, async ({ service, store }) => {
        const first = (await collectChatStream(service.streamChat(user, { message: "研究问题" }))).meta!;
        const id = first.conversationId;
        const part = { type: "research-report", taskId: "t1", title: "报告", evidenceCount: 2 };
        await store.nativeTransaction((db) => {
            db.prepare("UPDATE ai_messages SET parts_json=? WHERE id=?")
                .run(JSON.stringify([part]), first.messageId);
        });
        const exported = await service.exportConversation(user, id, "json");
        expect(JSON.parse(exported.content).messages.find((m: { id: string }) => m.id === first.messageId).parts).toEqual([part]);
    });
});
