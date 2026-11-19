#!/usr/bin/env python3
"""Build data/usda-sr.json from the USDA FoodData Central SR Legacy CSV download.

  curl -O https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip
  unzip FoodData_Central_sr_legacy_food_csv_2018-04.zip
  python3 tools/build_usda.py FoodData_Central_sr_legacy_food_csv_2018-04

Output: {"source": ..., "cats": [names], "foods": [[name, cat, kcal, protein, carbs, fat, [[portion, grams], ...]], ...]}
Values are per 100 g. Portions are USDA household measures ("1 medium (3" dia)" = 182 g).
"""
import csv
import json
import os
import sys

src = sys.argv[1]
out = os.path.join(os.path.dirname(__file__), '..', 'data', 'usda-sr.json')

def rows(name):
    with open(os.path.join(src, name), newline='', encoding='utf-8') as f:
        yield from csv.DictReader(f)

SKIP_CATS = {'Baby Foods', 'American Indian/Alaska Native Foods', 'Quality Control Materials', 'Branded Food Products Database'}
cats = {r['id']: r['description'] for r in rows('food_category.csv')}
units = {r['id']: r['name'] for r in rows('measure_unit.csv')}
NUTR = {'1008': 'kcal', '1003': 'protein', '1005': 'carbs', '1004': 'fat'}

foods = {}
for r in rows('food.csv'):
    cat = cats.get(r['food_category_id'], '')
    if cat in SKIP_CATS:
        continue
    name = r['description'].replace(" (Includes foods for USDA's Food Distribution Program)", '').strip()
    foods[r['fdc_id']] = {'name': name, 'cat': cat, 'kcal': None, 'protein': 0, 'carbs': 0, 'fat': 0, 'portions': []}

for r in rows('food_nutrient.csv'):
    f = foods.get(r['fdc_id'])
    k = NUTR.get(r['nutrient_id'])
    if f and k and r['amount'] != '':
        f[k] = float(r['amount'])

for r in rows('food_portion.csv'):
    f = foods.get(r['fdc_id'])
    if not f or not r['gram_weight']:
        continue
    amt = r['amount'] or '1'
    amt = amt[:-2] if amt.endswith('.0') else amt
    unit = '' if r['measure_unit_id'] == '9999' else units.get(r['measure_unit_id'], '')
    label = ' '.join(x for x in (amt, unit, r['modifier'] or r['portion_description']) if x).replace('""', '"')
    if 'NLEA' in label:
        continue
    f['portions'].append([label, round(float(r['gram_weight']), 1)])

cat_names = sorted({f['cat'] for f in foods.values()})
cat_idx = {c: i for i, c in enumerate(cat_names)}

def r1(x):
    x = round(x, 1)
    return int(x) if x == int(x) else x

out_foods = []
for f in foods.values():
    if f['kcal'] is None:
        continue
    out_foods.append([f['name'], cat_idx[f['cat']], round(f['kcal']), r1(f['protein']), r1(f['carbs']), r1(f['fat']), f['portions'][:6]])
out_foods.sort(key=lambda x: x[0].lower())

os.makedirs(os.path.dirname(out), exist_ok=True)
with open(out, 'w', encoding='utf-8') as fh:
    json.dump({'source': 'USDA FoodData Central, SR Legacy (April 2018). Values per 100 g.', 'cats': cat_names, 'foods': out_foods},
              fh, ensure_ascii=False, separators=(',', ':'))
print(len(out_foods), 'foods ->', os.path.abspath(out), os.path.getsize(out) // 1024, 'KB')
