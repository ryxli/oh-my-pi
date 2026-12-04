# Scene: {{label}}

## State
Written by the model that staged this cut.
{% for item in state %}
- {{ item }}
{% endfor %}
{% if evidence %}

## Evidence
{% for item in evidence %}
- {{ item }}
{% endfor %}
{% endif %}
{% if artifacts %}

## Artifacts
{% for item in artifacts %}
- {{ item }}
{% endfor %}
{% endif %}

## Objective
{{objective}}

## Exit condition
{{exit}}
{% if userMessages %}

{{ userMessages }}
{% endif %}

{{authority}}
