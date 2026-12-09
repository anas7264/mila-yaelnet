"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Engine = require("../static/adaptive-engine.js");
const Quiz = require("../static/quiz-engine.js");

const words = [
  {id:"w1",he:"שלום",ar:"سلام"},{id:"w2",he:"תודה",ar:"شكرًا"},{id:"w3",he:"בית",ar:"بيت"},
  {id:"w4",he:"ספר",ar:"كتاب"},{id:"w5",he:"דרך",ar:"طريق"},{id:"w6",he:"מים",ar:"ماء"},
  {id:"w7",he:"שמש",ar:"شمس"},{id:"w8",he:"ירח",ar:"قمر"},{id:"w9",he:"עיר",ar:"مدينة"},
  {id:"w10",he:"חלון",ar:"نافذة"},{id:"w11",he:"שולחן",ar:"طاولة"},{id:"w12",he:"מפתח",ar:"مفتاح"}
];
const fixedRandom=()=>0.271828;
function seededRandom(seed){let value=2166136261;for(const c of String(seed)){value^=c.charCodeAt(0);value=Math.imul(value,16777619);}return()=>{let t=value+=0x6D2B79F5;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
function makeQuestion(state){const current=Engine.currentQuestion(state,words);assert.ok(current);const question=Quiz.buildQuestion(current.word,words,{mode:current.direction,optionCount:4,random:seededRandom(current.questionId)});assert.ok(question);return{current,question};}

test("four-choice questions use the correct translation direction and unique labels",()=>{
  for(const direction of ["he-ar","ar-he"]){
    const target=words[0],q=Quiz.buildQuestion(target,words,{mode:direction,optionCount:4,random:fixedRandom});
    assert.equal(q.choices.length,4);
    assert.equal(q.prompt,direction==="he-ar"?target.he:target.ar);
    assert.equal(new Set(q.choices.map(c=>Quiz.normalizeText(c.text))).size,4);
    assert.equal(q.choices.filter(c=>c.wordId===target.id).length,1);
    for(const choice of q.choices){const w=words.find(x=>x.id===choice.wordId);assert.equal(choice.text,direction==="he-ar"?w.ar:w.he);}
  }
});

test("MCQ adaptive session uses a 10-word priority queue and deterministic choices survive reload",()=>{
  const state=Engine.startSession(Engine.createState(),words,"he-ar",fixedRandom,null,{mode:"multiple-choice",questionLimit:10});
  assert.equal(state.session.mode,"multiple-choice");
  assert.equal(state.session.questionLimit,10);
  assert.equal(state.session.queue.length,10);
  const q=makeQuestion(state),restored=Engine.normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.session.questionId,state.session.questionId);
  assert.deepEqual(makeQuestion(restored).question,q.question);
});

test("MCQ submissions reject invalid, typed, stale and duplicate responses",()=>{
  const state=Engine.startSession(Engine.createState(),words,"ar-he",fixedRandom,null,{mode:"multiple-choice",questionLimit:10});
  const {current,question}=makeQuestion(state),wrong=question.choices.find(c=>c.wordId!==current.wordId);
  const options={questionId:current.questionId,choiceIds:question.choices.map(c=>c.wordId)};
  assert.equal(Engine.submitChoiceAnswer(state,words,"not-a-choice",options).reason,"invalid-choice");
  assert.equal(Engine.submitChoiceAnswer(state,words,wrong.wordId,{...options,choiceIds:options.choiceIds.slice(0,3)}).reason,"invalid-choice");
  assert.equal(Engine.submitAnswer(state,words,current.word.ar,{questionId:current.questionId}).accepted,false);
  const result=Engine.submitChoiceAnswer(state,words,wrong.wordId,{...options,now:1000});
  assert.equal(result.accepted,true);
  assert.equal(result.correct,false);
  assert.equal(result.state.session.results[0].selectedWordId,wrong.wordId);
  assert.equal(result.state.session.queue.length,10);
  assert.equal(result.state.session.incorrect,1);
  assert.equal(Engine.getCard(result.state,current.wordId,"ar-he").incorrect,1);
  assert.equal(Engine.applyMultipleChoiceRating(result.state,"good").accepted,false);
  assert.equal(Engine.submitChoiceAnswer(result.state,words,wrong.wordId,options).accepted,false);
  assert.equal(Engine.advance(result.state,words).advanced,false);
});

test("MCQ scoring updates only its translation direction",()=>{
  const state=Engine.startSession(Engine.createState(),words,"he-ar",fixedRandom,null,{mode:"multiple-choice",questionLimit:10});
  const {current,question}=makeQuestion(state);
  const result=Engine.submitChoiceAnswer(state,words,current.wordId,{questionId:current.questionId,choiceIds:question.choices.map(c=>c.wordId),now:2000});
  assert.equal(result.accepted,true);
  assert.equal(result.correct,true);
  assert.equal(Engine.getCard(result.state,current.wordId,"he-ar").correct,1);
  assert.equal(Engine.getCard(result.state,current.wordId,"ar-he").attempts,0);
  const reported=Engine.setRetentionBand(result.state,null);
  const rated=Engine.applyMultipleChoiceRating(reported.state,"good");
  assert.equal(rated.accepted,true);
  assert.equal(Engine.getCard(rated.state,current.wordId,"he-ar").consecutiveCorrect,1);
  assert.equal(Engine.advance(rated.state,words).advanced,true);
});

test("the tenth MCQ answer completes the test without starting another cycle",()=>{
  let state=Engine.startSession(Engine.createState(),words,"he-ar",fixedRandom,null,{mode:"multiple-choice",questionLimit:10});
  for(let i=0;i<10;i++){
    const {current,question}=makeQuestion(state);
    const result=Engine.submitChoiceAnswer(state,words,current.wordId,{questionId:current.questionId,choiceIds:question.choices.map(c=>c.wordId),now:3000+i});
    assert.equal(result.accepted,true);
    state=result.state;
    state=Engine.setRetentionBand(state,null).state;
    const rated=Engine.applyMultipleChoiceRating(state,"good");
    assert.equal(rated.accepted,true);
    state=rated.state;
    const advanced=Engine.advance(state,words,fixedRandom);
    state=advanced.state;
    if(i<9){assert.equal(advanced.advanced,true);assert.equal(state.session.completed,false);}
    else{assert.equal(advanced.advanced,false);assert.equal(advanced.completed,true);assert.equal(state.session.completed,true);assert.equal(state.session.cursor,10);assert.equal(state.session.attempts,10);}
  }
  const restored=Engine.normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.session.completed,true);
  assert.equal(Engine.currentQuestion(restored,words),null);
});

test("legacy adaptive sessions remain recall sessions without a migration",()=>{
  const state=Engine.normalizeState({version:Engine.VERSION,progress:{},session:{
    id:"legacy",direction:"he-ar",queue:["w1"],cursor:0,cycle:1,retryCounts:{},answered:false,paused:false,
    questionId:"legacy:q",attempts:0,correct:0,incorrect:0,results:[],wrongWordIds:[]
  }});
  assert.equal(state.session.mode,"recall");
  assert.equal(state.session.completed,false);
});

test("adaptive page exposes both MCQ directions and the analytics format",()=>{
  const ui=fs.readFileSync(path.join(__dirname,"../static/adaptive-ui.js"),"utf8");
  const app=fs.readFileSync(path.join(__dirname,"../static/app.js"),"utf8");
  assert.match(ui,/data-adaptive-start="he-ar" data-adaptive-mode="multiple-choice"/);
  assert.match(ui,/data-adaptive-start="ar-he" data-adaptive-mode="multiple-choice"/);
  assert.match(ui,/data-adaptive-choice/);
  assert.match(ui,/submitChoiceAnswer/);
  assert.match(ui,/data-adaptive-retention/);
  assert.match(ui,/Engine\.applySelfRating/);
  assert.match(app,/مدة التذكّر المبلّغ عنها/);
  assert.match(app,/adaptive-mcq-he-ar/);
  assert.match(app,/adaptive-mcq-ar-he/);
});

test("prior adaptive failures rank the word earlier when due dates are equal",()=>{
  const state=Engine.createState();
  state.progress.w7={heToAr:{priority:12,failures:3},arToHe:{}};
  const session=Engine.startSession(state,words,"he-ar",fixedRandom,()=>null,{
    mode:"multiple-choice",questionLimit:10
  });
  assert.equal(session.session.queue[0],"w7");
});

test("a correct option marked as a guess keeps the adaptive word high priority",()=>{
  const state=Engine.startSession(Engine.createState(),words,"he-ar",fixedRandom,null,{mode:"multiple-choice",questionLimit:10});
  const {current,question}=makeQuestion(state);
  const submitted=Engine.submitChoiceAnswer(state,words,current.wordId,{
    questionId:current.questionId,choiceIds:question.choices.map(c=>c.wordId),now:5000
  });
  assert.equal(submitted.correct,true);
  const before=Engine.getCard(submitted.state,current.wordId,"he-ar");
  assert.equal(before.priority,0);
  assert.equal(before.consecutiveCorrect,0);
  const reported=Engine.setRetentionBand(submitted.state,null);
  const rated=Engine.applyMultipleChoiceRating(reported.state,"again");
  assert.equal(rated.accepted,true);
  const after=Engine.getCard(rated.state,current.wordId,"he-ar");
  assert.equal(after.priority,3);
  assert.equal(after.consecutiveCorrect,0);
  assert.equal(after.failures,1);
  assert.equal(rated.state.session.lastResult.rating,"again");
  assert.equal(Engine.applyMultipleChoiceRating(rated.state,"good").accepted,false);
});
